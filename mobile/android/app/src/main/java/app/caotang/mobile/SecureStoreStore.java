package app.caotang.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.regex.Pattern;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * The Android Keystore store of docs/architecture/mobile.md section 4: AES-256-GCM, one key per entry name, a fresh
 * nonce per write. The names follow mobile/src/secure-store.ts. The page reaches it only through SecureStorePlugin,
 * which refuses the reserved session prefix; AccountHttpPlugin uses this class directly for its own session entry.
 */
final class SecureStoreStore {

    private static final Pattern NAME = Pattern.compile("^[a-z0-9][a-z0-9._:-]{0,127}$");
    private static final String SESSION_PREFIX = "session:";
    private static final String PREFS = "caotang_secure_store";
    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String TAG = "CaotangSecureStore";
    private static final String ALIAS_PREFIX = "caotang.secure.";
    private static final int TAG_BITS = 128;

    private final SharedPreferences prefs;

    SecureStoreStore(Context context) {
        this.prefs = context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean isValidName(String name) {
        return name != null && NAME.matcher(name).matches();
    }

    static boolean isReserved(String name) {
        return name != null && name.startsWith(SESSION_PREFIX);
    }

    synchronized boolean put(String name, String value) {
        try {
            SecretKey key = ensureKey(name);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            // The key is randomized-encryption-required, so the Keystore draws a fresh nonce for every write and
            // refuses a caller-supplied one (CALLER_NONCE_PROHIBITED); the nonce it drew is stored beside the ciphertext.
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] nonce = cipher.getIV();
            byte[] sealed = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            String blob = Base64.encodeToString(nonce, Base64.NO_WRAP) + ":" + Base64.encodeToString(sealed, Base64.NO_WRAP);
            return prefs.edit().putString(name, blob).commit();
        } catch (Exception e) {
            return false;
        }
    }

    synchronized String get(String name) {
        String blob = prefs.getString(name, null);
        if (blob == null) return null;
        try {
            int sep = blob.indexOf(':');
            if (sep <= 0) return null;
            byte[] nonce = Base64.decode(blob.substring(0, sep), Base64.NO_WRAP);
            byte[] sealed = Base64.decode(blob.substring(sep + 1), Base64.NO_WRAP);
            KeyStore.Entry entry = keyStore().getEntry(ALIAS_PREFIX + name, null);
            if (!(entry instanceof KeyStore.SecretKeyEntry)) return null;
            SecretKey key = ((KeyStore.SecretKeyEntry) entry).getSecretKey();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, nonce));
            return new String(cipher.doFinal(sealed), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Removes the sealed value and its Keystore key. The two removals are checked apart: the disk commit answers
     * whether the prefs write succeeded, and the Keystore is read back to confirm the alias is gone. When neither
     * removal is confirmed the entry could still be read after a restart, so null is returned and the caller must
     * not report a deletion. Otherwise the answer is whether the entry existed.
     */
    synchronized Boolean delete(String name) {
        boolean hadValue = prefs.contains(name);
        boolean valueRemoved = false;
        try {
            valueRemoved = prefs.edit().remove(name).commit();
        } catch (Exception e) {
            valueRemoved = false;
        }
        boolean hadKey = false;
        boolean keyRemoved = false;
        try {
            KeyStore ks = keyStore();
            String alias = ALIAS_PREFIX + name;
            hadKey = ks.containsAlias(alias);
            if (hadKey) ks.deleteEntry(alias);
            keyRemoved = !ks.containsAlias(alias);
        } catch (Exception e) {
            keyRemoved = false;
        }
        if (!valueRemoved && !keyRemoved) {
            // Neither the sealed value on disk nor its key is confirmed gone: the entry could still be read after a
            // restart, so this is a failure, not a deletion. Neither the name nor the value is logged.
            Log.w(TAG, "an entry could be neither removed from disk nor stripped of its key");
            return null;
        }
        return hadValue || hadKey;
    }

    synchronized boolean has(String name) {
        if (!prefs.contains(name)) return false;
        try {
            return keyStore().containsAlias(ALIAS_PREFIX + name);
        } catch (Exception e) {
            return false;
        }
    }

    private KeyStore keyStore() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        return ks;
    }

    private SecretKey ensureKey(String name) throws Exception {
        KeyStore ks = keyStore();
        String alias = ALIAS_PREFIX + name;
        if (ks.containsAlias(alias)) {
            KeyStore.Entry entry = ks.getEntry(alias, null);
            if (entry instanceof KeyStore.SecretKeyEntry) return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
        }
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
            .build());
        return generator.generateKey();
    }
}
