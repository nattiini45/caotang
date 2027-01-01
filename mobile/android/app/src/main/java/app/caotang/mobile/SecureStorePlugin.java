package app.caotang.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

/**
 * SecureStore (docs/architecture/mobile.md section 4): put, get, delete, has over the Android Keystore store. Names
 * follow mobile/src/secure-store.ts; an entry under the reserved session prefix is the plugin's own and is refused.
 */
@CapacitorPlugin(name = "SecureStore")
public class SecureStorePlugin extends Plugin {

    private SecureStoreStore store;

    @Override
    public void load() {
        store = new SecureStoreStore(getContext());
    }

    private String acceptedName(PluginCall call) {
        String name = call.getString("name");
        if (!SecureStoreStore.isValidName(name)) {
            call.reject("invalid-name");
            return null;
        }
        if (SecureStoreStore.isReserved(name)) {
            call.reject("reserved-name");
            return null;
        }
        return name;
    }

    @PluginMethod
    public void put(PluginCall call) {
        String name = acceptedName(call);
        if (name == null) return;
        Object value = call.getData().opt("value");
        if (!(value instanceof String)) {
            call.reject("invalid-request");
            return;
        }
        if (!store.put(name, (String) value)) {
            call.reject("unavailable");
            return;
        }
        call.resolve(new JSObject());
    }

    @PluginMethod
    public void get(PluginCall call) {
        String name = acceptedName(call);
        if (name == null) return;
        JSObject reply = new JSObject();
        String value = store.get(name);
        reply.put("value", value == null ? JSONObject.NULL : value);
        call.resolve(reply);
    }

    @PluginMethod
    public void delete(PluginCall call) {
        String name = acceptedName(call);
        if (name == null) return;
        Boolean deleted = store.delete(name);
        if (deleted == null) {
            // Neither the sealed value nor its key could be confirmed removed; the entry may still be readable after
            // a restart, so the deletion is not acknowledged.
            call.reject("unavailable");
            return;
        }
        JSObject reply = new JSObject();
        reply.put("deleted", deleted);
        call.resolve(reply);
    }

    @PluginMethod
    public void has(PluginCall call) {
        String name = acceptedName(call);
        if (name == null) return;
        JSObject reply = new JSObject();
        reply.put("has", store.has(name));
        call.resolve(reply);
    }
}
