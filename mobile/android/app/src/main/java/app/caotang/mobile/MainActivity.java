package app.caotang.mobile;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginHandle;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SecureStorePlugin.class);
        registerPlugin(AccountHttpPlugin.class);
        registerPlugin(ExternalLinkPlugin.class);
        registerPlugin(FileOutPlugin.class);
        registerPlugin(AppNavPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                AppNavPlugin appNav = appNav();
                if (appNav != null && appNav.onHardwareBack()) return;
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
                setEnabled(true);
            }
        });
    }

    private AppNavPlugin appNav() {
        if (getBridge() == null) return null;
        PluginHandle handle = getBridge().getPlugin("AppNav");
        if (handle == null) return null;
        Plugin instance = handle.getInstance();
        return instance instanceof AppNavPlugin ? (AppNavPlugin) instance : null;
    }
}
