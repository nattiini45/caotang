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
import { payloadOf } from './vault-payload.js';

/**
 * The keychain methods the main process must offer for the page to have a key store. The host's own reads of a secret (`read`,
 * `readFor`) and of where a key belongs stay inside the host, where no page can ask for them.
 */
export type NativeKeyVault = Pick<
  OsKeyVault,
  'available' | 'put' | 'putReplacement' | 'putHeaders' | 'headers' | 'keyState' | 'revision' | 'has' | 'remove' | 'restore'
>;

/** What `reveal` answers for a stored key: a handle, never the key. */
export function nativeKeyStore(vault: NativeKeyVault): KeyStore {
  /** The key a page is answered with: the handle, a headers-only entry's empty key (#868), or undefined for an id that holds nothing. */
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
      // A headers-only edit hands back the payload it read, whose key is this store's handle: the stored secret stays and only the
      // headers move (#863). Sealing the handle over the real key would destroy it.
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
      return payloadOf(apiKey, headers);
    },

    credentialRevision: (id) => vault.revision(id),
    has: (id) => vault.has(id),
    remove: (id) => vault.remove(id),
    restore: (id) => vault.restore(id),
  };
}
