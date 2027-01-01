package app.caotang.mobile;

import android.content.Context;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.CookieHandler;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * AccountHttp (docs/architecture/mobile.md section 4, hosted.md section 2.8): the scoped transport. The policy comes
 * from assets/account-http.json; the session cookie lives in this plugin's own sealed entry and never reaches the page.
 * A refusal rejects with its code as the message, which the page reads as error.message.
 */
@CapacitorPlugin(name = "AccountHttp")
public class AccountHttpPlugin extends Plugin {

    private static final Pattern CALL_ID = Pattern.compile("^[a-f0-9-]{36}$");
    /** The largest body one native call carries; a larger one is staged in chunks and sent by id (mobile/src/account-http.ts). */
    private static final int INLINE_BODY_LIMIT = 1_048_576;
    /** The longest base64 inline body that can decode within INLINE_BODY_LIMIT; a longer string is refused undecoded. */
    private static final int INLINE_BODY_ENCODED_LIMIT = (INLINE_BODY_LIMIT * 4) / 3 + 8;
    /** The longest account origin string accepted (mobile/src/account-http.ts ACCOUNT_ORIGIN_LIMIT). */
    private static final int ACCOUNT_ORIGIN_LIMIT = 2048;
    /** The longest session token the server could have issued (mobile/src/account-http.ts SESSION_TOKEN_LIMIT). */
    private static final int SESSION_TOKEN_LIMIT = 4096;
    private static final Pattern SESSION = Pattern.compile("^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$");
    private static final String SESSION_PREFIX = "session:";

    private static final class CallState {
        final String id;
        volatile boolean aborted = false;
        volatile HttpURLConnection connection = null;

        CallState(String id) {
            this.id = id;
        }
    }

    private static final class RequestPlan {
        final String id;
        final String origin;
        final String token;
        final String method;
        final String path;
        final List<String[]> headers;
        final byte[] inlineBody;
        final File stagedFile;
        final long bodyBytes;

        RequestPlan(String id, String origin, String token, String method, String path, List<String[]> headers,
                    byte[] inlineBody, File stagedFile, long bodyBytes) {
            this.id = id;
            this.origin = origin;
            this.token = token;
            this.method = method;
            this.path = path;
            this.headers = headers;
            this.inlineBody = inlineBody;
            this.stagedFile = stagedFile;
            this.bodyBytes = bodyBytes;
        }
    }

    private static final class TooLargeException extends Exception {}

    private SecureStoreStore store;
    private AccountHttpPolicy policy;
    private ExecutorService executor;
    private final Map<String, CallState> calls = new ConcurrentHashMap<>();
    private volatile String configuredOrigin;
    private volatile String sessionToken;

    @Override
    public void load() {
        // Android's HTTP stack learns cookies from Set-Cookie and appends them to any Cookie header it sends
        // through the process-wide CookieHandler; the session cookie must live in this plugin alone, so clear it.
        if (CookieHandler.getDefault() != null) CookieHandler.setDefault(null);
        store = new SecureStoreStore(getContext());
        try {
            policy = AccountHttpPolicy.load(getContext());
        } catch (Exception e) {
            policy = null;
        }
        executor = Executors.newCachedThreadPool();
        deleteRecursively(stageDir());
    }

    @Override
    protected void handleOnDestroy() {
        abortAll();
        if (executor != null) executor.shutdownNow();
    }

    // ---- configure / session -------------------------------------------------------------------------------------

    @PluginMethod
    public void configure(PluginCall call) {
        Object raw = call.getData().opt("origin");
        String origin = raw instanceof String ? accountOrigin((String) raw) : null;
        if (origin == null) {
            call.reject("invalid-request");
            return;
        }
        abortAll();
        synchronized (this) {
            configuredOrigin = origin;
            sessionToken = store == null ? null : store.get(sessionEntryName(origin));
        }
        JSObject reply = new JSObject();
        reply.put("origin", origin);
        call.resolve(reply);
    }

    @PluginMethod
    public void session(PluginCall call) {
        String origin;
        String token;
        synchronized (this) {
            origin = configuredOrigin;
            token = sessionToken;
        }
        JSObject reply = new JSObject();
        reply.put("origin", origin == null ? JSONObject.NULL : origin);
        reply.put("signedIn", token != null);
        call.resolve(reply);
    }

    @PluginMethod
    public void clearSession(PluginCall call) {
        abortAll();
        String origin;
        synchronized (this) {
            origin = configuredOrigin;
            sessionToken = null;
        }
        if (origin != null && store != null) store.delete(sessionEntryName(origin));
        call.resolve(new JSObject());
    }

    // ---- staging -------------------------------------------------------------------------------------------------

    @PluginMethod
    public void stage(PluginCall call) {
        if (policy == null) {
            call.reject("unavailable");
            return;
        }
        String id = call.getString("id");
        if (id == null || !CALL_ID.matcher(id).matches()) {
            call.reject("invalid-request");
            return;
        }
        File file = stagedFile(id);
        // A live request is reading this stage, so a second caller must neither append to it nor delete it.
        synchronized (calls) {
            if (calls.containsKey(id)) {
                call.reject("invalid-request");
                return;
            }
        }
        // From here on the stage belongs to this call alone, and every refusal removes what earlier chunks left behind.
        String chunk = call.getString("chunk");
        if (chunk == null) {
            refuse(call, file, "invalid-request");
            return;
        }
        byte[] bytes;
        try {
            bytes = Base64.decode(chunk, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            refuse(call, file, "invalid-request");
            return;
        }
        long existing = file.exists() ? file.length() : 0;
        if (existing + bytes.length > policy.maxBodyBytes) {
            refuse(call, file, "too-large");
            return;
        }
        try {
            File parent = file.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) throw new IOException("no stage directory");
            try (FileOutputStream out = new FileOutputStream(file, true)) {
                out.write(bytes);
            }
        } catch (IOException e) {
            refuse(call, file, "unavailable");
            return;
        }
        JSObject reply = new JSObject();
        reply.put("size", existing + bytes.length);
        call.resolve(reply);
    }

    @PluginMethod
    public void abort(PluginCall call) {
        String id = call.getString("id");
        if (id != null) {
            CallState state = calls.get(id);
            if (state != null) {
                state.aborted = true;
                HttpURLConnection connection = state.connection;
                if (connection != null) connection.disconnect();
            }
            if (CALL_ID.matcher(id).matches()) {
                //noinspection ResultOfMethodCallIgnored
                stagedFile(id).delete();
            }
        }
        call.resolve(new JSObject());
    }

    // ---- request -------------------------------------------------------------------------------------------------

    @PluginMethod
    public void request(PluginCall call) {
        JSObject data = call.getData();
        Object idRaw = data.opt("id");
        Object urlRaw = data.opt("url");
        Object methodRaw = data.opt("method");
        Object headersRaw = data.opt("headers");
        // The staged body, when the call names a valid staged id, is resolved first so every refusal below deletes the
        // bytes the call will never send, as FileOutPlugin does for a refused save or share.
        File stagedFile = null;
        if (idRaw instanceof String && CALL_ID.matcher((String) idRaw).matches() && Boolean.TRUE.equals(data.opt("staged"))) {
            stagedFile = stagedFile((String) idRaw);
        }
        boolean staged = stagedFile != null;
        AccountHttpPolicy limits = policy;
        if (limits == null) {
            refuse(call, stagedFile, "unavailable");
            return;
        }
        String origin;
        String token;
        synchronized (this) {
            origin = configuredOrigin;
            token = sessionToken;
        }
        if (origin == null || token == null) {
            refuse(call, stagedFile, "no-session");
            return;
        }
        if (!(idRaw instanceof String) || !CALL_ID.matcher((String) idRaw).matches()) {
            call.reject("invalid-request");
            return;
        }
        String id = (String) idRaw;
        if (!(urlRaw instanceof String) || ((String) urlRaw).length() > limits.maxUrlLength) {
            refuse(call, stagedFile, "invalid-request");
            return;
        }
        if (!(methodRaw instanceof String)) {
            refuse(call, stagedFile, "invalid-request");
            return;
        }
        String method = (String) methodRaw;
        if (!(headersRaw instanceof JSONArray) || ((JSONArray) headersRaw).length() > limits.maxHeaders) {
            refuse(call, stagedFile, "invalid-request");
            return;
        }
        JSONArray headers = (JSONArray) headersRaw;
        String path = requestPath((String) urlRaw, origin);
        if (path == null) {
            refuse(call, stagedFile, "invalid-route");
            return;
        }
        AccountHttpPolicy.Route route = limits.routeFor(path, method);
        if (route == null) {
            refuse(call, stagedFile, "invalid-route");
            return;
        }
        // The route answered the method in whatever case it arrived in. The HTTP stack only takes the canonical
        // upper-case token (setRequestMethod throws for "get"), so it is upper-cased here once and that token is what
        // the body rule and perform() see (mobile/src/account-http.ts canonicalMethod).
        method = method.toUpperCase(Locale.ROOT);
        String methodToken = method.toLowerCase(Locale.ROOT);
        List<String[]> safeHeaders = new ArrayList<>();
        for (int i = 0; i < headers.length(); i++) {
            Object row = headers.opt(i);
            if (!(row instanceof JSONArray)) {
                refuse(call, stagedFile, "invalid-header");
                return;
            }
            JSONArray pair = (JSONArray) row;
            if (pair.length() != 2) {
                refuse(call, stagedFile, "invalid-header");
                return;
            }
            Object nameRaw = pair.opt(0);
            Object valueRaw = pair.opt(1);
            if (!(nameRaw instanceof String) || !(valueRaw instanceof String)) {
                refuse(call, stagedFile, "invalid-header");
                return;
            }
            String headerName = (String) nameRaw;
            String headerValue = (String) valueRaw;
            // A value with a carriage return or a line feed is refused here rather than handed to the HTTP stack, whose
            // setRequestProperty throws on it and would turn the refusal into "unavailable" (mobile/src/account-http.ts).
            if (!limits.allowedHeaders.contains(headerName.toLowerCase(Locale.ROOT))
                || headerValue.length() > limits.maxHeaderValue
                || headerValue.indexOf('\r') >= 0 || headerValue.indexOf('\n') >= 0) {
                refuse(call, stagedFile, "invalid-header");
                return;
            }
            safeHeaders.add(new String[] { headerName, headerValue });
        }
        Object bodyRaw = data.opt("body");
        boolean inlinePresent = bodyRaw instanceof String;
        if (!staged && bodyRaw != null && !JSONObject.NULL.equals(bodyRaw) && !inlinePresent) {
            call.reject("invalid-request");
            return;
        }
        // A body is the bytes it carries, as mobile/src/account-http.ts counts them. Zero bytes is no body on any
        // method, and an empty inline body is no body either: the twin's bodyBytes: 0 means the same, so neither
        // asks the route's body rule for a body that carries nothing. A staged body is a file: the route's body rule
        // is asked first, then the stage must hold something rather than be sent as a zero-length body.
        long bodyBytes = 0;
        byte[] inlineBytes = null;
        if (staged) {
            if (!route.bodyMethods.contains(methodToken)) {
                refuse(call, stagedFile, "invalid-route");
                return;
            }
            if (!stagedFile.exists() || stagedFile.length() == 0) {
                refuse(call, stagedFile, "invalid-request");
                return;
            }
            bodyBytes = stagedFile.length();
            if (bodyBytes > limits.maxBodyBytes) {
                refuse(call, stagedFile, "too-large");
                return;
            }
        } else if (inlinePresent) {
            String text = (String) bodyRaw;
            if (!text.isEmpty()) {
                if ((long) text.length() > INLINE_BODY_ENCODED_LIMIT) {
                    // Certainly over the inline limit. It carries a body, so the route's body rule is decided first,
                    // as the twin decides it, without decoding anything.
                    call.reject(route.bodyMethods.contains(methodToken) ? "too-large" : "invalid-route");
                    return;
                }
                try {
                    inlineBytes = Base64.decode(text, Base64.DEFAULT);
                } catch (IllegalArgumentException e) {
                    call.reject("invalid-request");
                    return;
                }
                bodyBytes = inlineBytes.length;
                if (bodyBytes > 0 && !route.bodyMethods.contains(methodToken)) {
                    call.reject("invalid-route");
                    return;
                }
                if (bodyBytes > limits.maxBodyBytes) {
                    call.reject("too-large");
                    return;
                }
                if (bodyBytes == 0) {
                    // Base64 text that decodes to nothing is no body either.
                    inlineBytes = null;
                }
            }
        }
        CallState state = new CallState(id);
        synchronized (calls) {
            if (calls.containsKey(id)) {
                // A live call owns this id and the body it staged; a second call must not delete bytes it is sending.
                call.reject("invalid-request");
                return;
            }
            if (calls.size() >= limits.maxCalls) {
                refuse(call, stagedFile, "too-many-calls");
                return;
            }
            calls.put(id, state);
        }
        RequestPlan plan = new RequestPlan(id, origin, token, method, path, safeHeaders, inlineBytes, stagedFile, bodyBytes);
        executor.execute(() -> perform(call, plan, state, limits));
    }

    /** Rejects a refused call and removes the staged body it will never send, so the bytes do not wait in the cache. */
    private static void refuse(PluginCall call, File stagedFile, String code) {
        if (stagedFile != null) {
            //noinspection ResultOfMethodCallIgnored
            stagedFile.delete();
        }
        call.reject(code);
    }

    private void perform(PluginCall call, RequestPlan plan, CallState state, AccountHttpPolicy limits) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(plan.origin + plan.path).openConnection();
            state.connection = connection;
            if (state.aborted) throw new IOException("aborted");
            connection.setRequestMethod(plan.method);
            connection.setConnectTimeout(limits.timeoutMs);
            connection.setReadTimeout(limits.timeoutMs);
            connection.setInstanceFollowRedirects(limits.followRedirects);
            connection.setUseCaches(false);
            connection.setDoInput(true);
            connection.setRequestProperty("Origin", plan.origin);
            connection.setRequestProperty("Cookie", limits.cookieName + "=" + plan.token);
            for (String[] header : plan.headers) connection.setRequestProperty(header[0], header[1]);
            if (plan.bodyBytes > 0) {
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(plan.bodyBytes);
                try (OutputStream out = connection.getOutputStream()) {
                    if (plan.stagedFile != null) {
                        try (InputStream in = new FileInputStream(plan.stagedFile)) {
                            copy(in, out);
                        }
                    } else if (plan.inlineBody != null) {
                        out.write(plan.inlineBody);
                    }
                }
            }
            int status = connection.getResponseCode();
            Map<String, List<String>> fields = connection.getHeaderFields();
            JSArray exposedHeaders = new JSArray();
            List<String> setCookies = new ArrayList<>();
            if (fields != null) {
                for (Map.Entry<String, List<String>> entry : fields.entrySet()) {
                    String name = entry.getKey();
                    if (name == null) continue;
                    String lower = name.toLowerCase(Locale.ROOT);
                    if (lower.equals("set-cookie") && entry.getValue() != null) setCookies.addAll(entry.getValue());
                    if (limits.exposedResponseHeaders.contains(lower) && entry.getValue() != null) {
                        for (String value : entry.getValue()) exposedHeaders.put(headerPair(lower, value));
                    }
                }
            }
            InputStream stream = null;
            if (status >= 400) {
                stream = connection.getErrorStream();
            } else if (status != 204 && status != 304) {
                try {
                    stream = connection.getInputStream();
                } catch (IOException ignored) {
                    stream = null;
                }
            }
            byte[] body = readBounded(stream, limits.maxResponseBytes);
            if (state.aborted) {
                call.reject("unavailable");
                return;
            }
            String captured = sessionTokenFromSetCookie(setCookies, limits.cookieName);
            if (captured != null) captureSession(plan.origin, captured);
            JSObject reply = new JSObject();
            reply.put("status", status);
            reply.put("headers", exposedHeaders);
            reply.put("body", body == null ? JSONObject.NULL : Base64.encodeToString(body, Base64.NO_WRAP));
            call.resolve(reply);
        } catch (TooLargeException e) {
            call.reject("too-large");
        } catch (Exception e) {
            call.reject("unavailable");
        } finally {
            if (connection != null) connection.disconnect();
            calls.remove(plan.id);
            if (plan.stagedFile != null) {
                //noinspection ResultOfMethodCallIgnored
                plan.stagedFile.delete();
            }
        }
    }

    private void captureSession(String origin, String token) {
        synchronized (this) {
            if (!origin.equals(configuredOrigin)) return;
            if (store != null) store.put(sessionEntryName(origin), token);
            sessionToken = token;
        }
    }

    private void abortAll() {
        for (CallState state : calls.values()) {
            state.aborted = true;
            HttpURLConnection connection = state.connection;
            if (connection != null) connection.disconnect();
        }
    }

    // ---- rules shared with mobile/src/account-http.ts ------------------------------------------------------------

    /** The origin an account server may be pinned to: HTTPS, no credentials, nothing after the origin. */
    static String accountOrigin(String raw) {
        if (raw == null || raw.length() > ACCOUNT_ORIGIN_LIMIT) return null;
        String input = raw.trim();
        if (input.isEmpty()) return null;
        try {
            URI uri = new URI(input);
            if (uri.getScheme() == null || !uri.getScheme().equalsIgnoreCase("https")) return null;
            if (uri.getRawUserInfo() != null || uri.getRawAuthority() == null) return null;
            if (uri.getRawQuery() != null || uri.getRawFragment() != null) return null;
            String path = uri.getRawPath();
            if (path != null && !path.isEmpty() && !path.equals("/")) return null;
            String host = uri.getHost();
            if (host == null || host.isEmpty()) return null;
            int port = uri.getPort();
            if (port < -1 || port > 65535) return null;
            String authority = host.toLowerCase(Locale.ROOT);
            if (port != -1 && port != 443) authority += ":" + port;
            return "https://" + authority;
        } catch (Exception e) {
            return null;
        }
    }

    /** The path of a request URL when it is the pinned origin with nothing after the path; null otherwise. */
    static String requestPath(String url, String origin) {
        try {
            URI uri = new URI(url);
            if (uri.getRawUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null) return null;
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null || host.isEmpty()) return null;
            int port = uri.getPort();
            if (port < -1 || port > 65535) return null;
            String canonical = scheme.toLowerCase(Locale.ROOT) + "://" + host.toLowerCase(Locale.ROOT);
            if (port != -1 && port != 443) canonical += ":" + port;
            if (!canonical.equals(origin)) return null;
            String path = uri.getRawPath();
            if (path == null || path.isEmpty()) return null;
            return path;
        } catch (Exception e) {
            return null;
        }
    }

    static boolean isSessionToken(String value) {
        return value != null && value.length() <= SESSION_TOKEN_LIMIT && SESSION.matcher(value).matches();
    }

    static String sessionTokenFromSetCookie(List<String> headers, String cookieName) {
        for (String header : headers) {
            if (header == null) continue;
            String pair = header;
            int semicolon = pair.indexOf(';');
            if (semicolon >= 0) pair = pair.substring(0, semicolon);
            int at = pair.indexOf('=');
            if (at <= 0 || !pair.substring(0, at).equals(cookieName)) continue;
            String token = pair.substring(at + 1);
            if (isSessionToken(token)) return token;
        }
        return null;
    }

    static String sessionEntryName(String origin) {
        try {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] hash = digest.digest(origin.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder();
            for (byte b : hash) hex.append(String.format(Locale.ROOT, "%02x", b));
            return SESSION_PREFIX + hex;
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static JSArray headerPair(String name, String value) {
        JSArray pair = new JSArray();
        try {
            pair.put(name);
            pair.put(value);
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
        return pair;
    }

    private static byte[] readBounded(InputStream stream, long max) throws IOException, TooLargeException {
        if (stream == null) return null;
        try (InputStream in = stream) {
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buffer = new byte[65536];
            long total = 0;
            int read;
            while ((read = in.read(buffer)) > 0) {
                total += read;
                if (total > max) throw new TooLargeException();
                out.write(buffer, 0, read);
            }
            return out.toByteArray();
        }
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[65536];
        int read;
        while ((read = in.read(buffer)) > 0) out.write(buffer, 0, read);
    }

    private File stageDir() {
        return new File(getContext().getCacheDir(), "account_http");
    }

    private File stagedFile(String id) {
        return new File(stageDir(), id);
    }

    private static void deleteRecursively(File file) {
        if (file == null || !file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) {
            for (File child : children) deleteRecursively(child);
        }
        //noinspection ResultOfMethodCallIgnored
        file.delete();
    }
}
