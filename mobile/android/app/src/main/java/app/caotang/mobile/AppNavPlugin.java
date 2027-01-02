package app.caotang.mobile;

import android.app.Activity;
import android.webkit.WebView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Arrays;
import java.util.List;

/**
 * AppNav (docs/architecture/mobile.md section 4, section 6.1): moves the WebView between the app entry and the account
 * entry, and reports the hardware back button. The paths are the closed list of mobile/src/app-nav.ts.
 */
@CapacitorPlugin(name = "AppNav")
public class AppNavPlugin extends Plugin {

    private static final List<String> NAV_PATHS = Arrays.asList("/", "/index.html", "/account/index.html");
    private static final String BACK_EVENT = "back";

    /**
     * Moves the WebView to one of the app's own documents. The bridge method is `navigate`: `goto` is a Java
     * keyword, so a method cannot carry that name, and the page calls this one (apps/desktop/src/mobile/host.ts).
     */
    @PluginMethod
    public void navigate(PluginCall call) {
        Object raw = call.getData().opt("path");
        if (!(raw instanceof String) || !NAV_PATHS.contains(raw)) {
            call.reject("invalid-path");
            return;
        }
        final String path = (String) raw;
        final WebView webView = getBridge().getWebView();
        getActivity().runOnUiThread(() -> {
            String base = getBridge().getLocalUrl();
            if (base == null) base = "";
            while (base.endsWith("/")) base = base.substring(0, base.length() - 1);
            webView.loadUrl(base + path);
            JSObject reply = new JSObject();
            reply.put("path", path);
            call.resolve(reply);
        });
    }

    /** The platform default: the WebView's own back when it has one, else leaving the app. */
    @PluginMethod
    public void back(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!webViewBack()) {
                Activity activity = getActivity();
                if (activity != null) activity.finish();
            }
            call.resolve(new JSObject());
        });
    }

    /**
     * Called from MainActivity's back callback on the main thread. Sends the back event and consumes the press while
     * the page listens; otherwise does the default (WebView back), and answers false so the app leaves.
     */
    public boolean onHardwareBack() {
        if (hasListeners(BACK_EVENT)) {
            notifyListeners(BACK_EVENT, new JSObject());
            return true;
        }
        return webViewBack();
    }

    private boolean webViewBack() {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return false;
    }
}
