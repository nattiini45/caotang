package app.caotang.mobile;

import android.content.Context;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The account transport policy, read from assets/account-http.json, the one file mobile/src/account-http.ts also
 * imports. The Java plugin refuses what the TypeScript twin refuses because both read this file (mobile.md section 4).
 */
final class AccountHttpPolicy {

    static final class Route {
        final String path;
        final Pattern pattern;
        final Set<String> methods;
        final Set<String> bodyMethods;

        Route(String path, Pattern pattern, Set<String> methods, Set<String> bodyMethods) {
            this.path = path;
            this.pattern = pattern;
            this.methods = methods;
            this.bodyMethods = bodyMethods;
        }
    }

    final String cookieName;
    final long maxBodyBytes;
    final long maxResponseBytes;
    final int maxCalls;
    final int maxHeaders;
    final int maxHeaderValue;
    final int maxUrlLength;
    final int timeoutMs;
    final boolean followRedirects;
    final Set<String> allowedHeaders;
    final Set<String> exposedResponseHeaders;
    final List<Route> routes;

    private AccountHttpPolicy(JSONObject json) throws Exception {
        cookieName = json.getString("cookieName");
        maxBodyBytes = json.getLong("maxBodyBytes");
        maxResponseBytes = json.getLong("maxResponseBytes");
        maxCalls = json.getInt("maxCalls");
        maxHeaders = json.getInt("maxHeaders");
        maxHeaderValue = json.getInt("maxHeaderValue");
        maxUrlLength = json.getInt("maxUrlLength");
        timeoutMs = json.getInt("timeoutMs");
        followRedirects = json.optBoolean("followRedirects", false);
        allowedHeaders = stringSet(json.getJSONArray("allowedHeaders"));
        exposedResponseHeaders = stringSet(json.getJSONArray("exposedResponseHeaders"));
        routes = new ArrayList<>();
        JSONArray rows = json.getJSONArray("routes");
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            String path = row.has("path") && !row.isNull("path") ? row.getString("path") : null;
            Pattern pattern = row.has("pattern") && !row.isNull("pattern") ? Pattern.compile(row.getString("pattern")) : null;
            routes.add(new Route(path, pattern, stringSet(row.getJSONArray("methods")), stringSet(row.getJSONArray("bodyMethods"))));
        }
    }

    private static Set<String> stringSet(JSONArray array) throws Exception {
        Set<String> set = new HashSet<>();
        for (int i = 0; i < array.length(); i++) set.add(array.getString(i).toLowerCase(Locale.ROOT));
        return set;
    }

    static AccountHttpPolicy load(Context context) throws Exception {
        try (InputStream in = context.getAssets().open("account-http.json")) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int read;
            while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
            return new AccountHttpPolicy(new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8)));
        }
    }

    /** The route a path and method may use, or null when the policy names none (mobile/src/account-http.ts routeFor). */
    Route routeFor(String path, String method) {
        for (Route route : routes) {
            boolean matches = route.path != null ? route.path.equals(path)
                : (route.pattern != null && route.pattern.matcher(path).find());
            if (matches && route.methods.contains(method.toLowerCase(Locale.ROOT))) return route;
        }
        return null;
    }
}
