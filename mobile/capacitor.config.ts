import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Caotang for Android (docs/architecture/mobile.md §3). The web build is the studio; this file only says where it
 * lives, what the app is called and which platform floors it has. No server address and no key is configured here.
 */
const config: CapacitorConfig = {
  appId: 'app.caotang.mobile',
  appName: 'Caotang',
  // The mobile mode of the app's own build (`pnpm --filter @caotang/web build:mobile`), never the web build: the three
  // entries and the host bridge live there (mobile.md §3.1).
  webDir: '../apps/desktop/dist-mobile',
  plugins: {
    // Capacitor's own HTTP and cookie plugins are not registered on the bridge (Bridge.java: isDisabled reads `disabled`
    // for these two). Every account request goes through the AccountHttp plugin, and the account document's
    // connect-src 'self' stays the page's own rule (mobile.md §4). SystemBars stays registered: the studio draws behind
    // the system bars.
    CapacitorHttp: { disabled: true },
    CapacitorCookies: { disabled: true },
  },
  android: {
    // The studio draws behind the system bars (index.html: viewport-fit=cover).
    backgroundColor: '#00000000',
    allowMixedContent: false,
    captureInput: true,
    // Off unless a local build asks for it with CAPACITOR_WEBVIEW_DEBUG=1, so a developer can attach Chrome's inspector
    // to the WebView. The value is written into the app at `cap sync` time and stays there, so a release build whose
    // generated configuration has it on fails instead of shipping it (mobile.md §4).
    webContentsDebuggingEnabled: process.env['CAPACITOR_WEBVIEW_DEBUG'] === '1',
    // Capacitor's own log of plugin calls carries their data — base64 file bytes, sealed values — and base64 redacts
    // nothing, so it is off in every build. Attaching an inspector does not turn it on; what a developer needs is logged
    // by the app's own plugins, with names and values left out. Read by CapConfig.java as android.loggingBehavior.
    loggingBehavior: 'none',
  },
  server: {
    androidScheme: 'https',
  },
};

export default config;
