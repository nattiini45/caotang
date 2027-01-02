package app.caotang.mobile;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import androidx.browser.customtabs.CustomTabsClient;
import androidx.browser.customtabs.CustomTabsIntent;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.MalformedURLException;
import java.net.URL;

/**
 * ExternalLink (docs/architecture/mobile.md section 4, section 6.4): hands a web address to Android Custom Tabs. The
 * WebView never navigates to a remote page. The URL rule follows mobile/src/external-link.ts.
 */
@CapacitorPlugin(name = "ExternalLink")
public class ExternalLinkPlugin extends Plugin {

    @PluginMethod
    public void open(PluginCall call) {
        Object raw = call.getData().opt("url");
        String url = raw instanceof String ? checkExternalUrl((String) raw) : null;
        if (url == null) {
            call.reject("invalid-url");
            return;
        }
        getActivity().runOnUiThread(() -> {
            JSObject reply = new JSObject();
            Uri uri = Uri.parse(url);
            try {
                // Custom Tabs only when a browser on this device advertises them (CustomTabsClient.getPackageName).
                // Without one the plain ACTION_VIEW with CATEGORY_BROWSABLE is what a browser's filter matches. The
                // check is on an installed browser, never on the CustomTabsIntent.Builder's own intent: that intent
                // carries ACTION_VIEW with extras and no data, so resolveActivity on it matches nothing and every
                // link would answer opened:false without launching.
                if (hasCustomTabsProvider()) {
                    CustomTabsIntent intent = new CustomTabsIntent.Builder().setShowTitle(true).build();
                    intent.launchUrl(getActivity(), uri);
                } else {
                    Intent view = new Intent(Intent.ACTION_VIEW, uri);
                    view.addCategory(Intent.CATEGORY_BROWSABLE);
                    getActivity().startActivity(view);
                }
                reply.put("opened", true);
            } catch (ActivityNotFoundException e) {
                // Nothing on the device opens web addresses.
                reply.put("opened", false);
            } catch (Exception e) {
                reply.put("opened", false);
            }
            call.resolve(reply);
        });
    }

    /** Whether an installed browser provides Android Custom Tabs. */
    private boolean hasCustomTabsProvider() {
        try {
            return CustomTabsClient.getPackageName(getContext(), null) != null;
        } catch (Exception e) {
            return false;
        }
    }

    /** The longest address handed to a browser (mobile/src/external-link.ts EXTERNAL_LINK_LIMIT). */
    private static final int EXTERNAL_LINK_LIMIT = 2048;

    /** A web address Custom Tabs may open: http(s), no credentials, no surrounding whitespace, at most EXTERNAL_LINK_LIMIT characters. */
    static String checkExternalUrl(String input) {
        if (input == null || input.length() > EXTERNAL_LINK_LIMIT) return null;
        // Surrounding whitespace is refused rather than trimmed, as mobile/src/external-link.ts refuses it.
        if (!input.trim().equals(input)) return null;
        // A plain http(s) address only: the scheme is followed by "://" and a non-empty authority with no credentials
        // (not even an empty "@") and no backslash, as mobile/src/external-link.ts requires.
        int scheme;
        if (input.regionMatches(true, 0, "https://", 0, 8)) scheme = 8;
        else if (input.regionMatches(true, 0, "http://", 0, 7)) scheme = 7;
        else return null;
        String rest = input.substring(scheme);
        int end = rest.length();
        for (int i = 0; i < rest.length(); i++) {
            char c = rest.charAt(i);
            if (c == '/' || c == '?' || c == '#') {
                end = i;
                break;
            }
        }
        String authority = rest.substring(0, end);
        if (authority.isEmpty() || authority.indexOf('@') >= 0 || authority.indexOf('\\') >= 0) return null;
        try {
            URL url = new URL(input);
            String protocol = url.getProtocol();
            if (!(protocol.equals("https") || protocol.equals("http"))) return null;
            if (url.getUserInfo() != null) return null;
            if (url.getHost() == null || url.getHost().isEmpty()) return null;
            // A port outside the usable range cannot be opened by a browser.
            int port = url.getPort();
            if (port < -1 || port > 65535) return null;
            return url.toExternalForm();
        } catch (MalformedURLException e) {
            return null;
        }
    }
}
