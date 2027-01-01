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

    synchronized boolean delete(String name) {
        boolean existed = prefs.contains(name);
        prefs.edit().remove(name).commit();
        try {
            KeyStore ks = keyStore();
            if (ks.containsAlias(ALIAS_PREFIX + name)) {
                ks.deleteEntry(ALIAS_PREFIX + name);
                existed = true;
            }
        } catch (Exception e) {
            // The sealed value is gone either way, so the entry no longer exists and nothing can open the key
            // again. The failure is written to the log instead of being left silent, because the alias then
            // stays in the Keystore until the app is uninstalled. Neither the name nor the value is logged.
            Log.w(TAG, "could not remove the key of an entry that is already gone");
        }
        return existed;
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
