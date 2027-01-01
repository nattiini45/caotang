# Caotang for Android

The Capacitor shell around the web app ([docs/architecture/mobile.md](../docs/architecture/mobile.md)): one Android app that
opens local projects on the device with no account and no network, and can connect to a Caotang account server when the
writer wants it.

- Application id: `app.caotang.mobile`
- Minimum Android 10 (API 29), target API 36, compiled against API 37.
- Version name and version code come from `mobile/package.json` (`version`, `versionCode`).
- The page is the web app's own build, in its `mobile` mode; nothing here is a second studio.

## What a clean checkout needs

- Node.js in a version the root `package.json` allows, and `pnpm` in the version `packageManager` pins (`corepack enable`).
- **JDK 21.** Capacitor 9's Android library is compiled for Java 21 and the Gradle build refuses an older JDK. Point
  `JAVA_HOME` at a JDK 21 before building; a portable JDK is enough, nothing has to be installed system-wide.
- The Android SDK with platform 37 and its build tools, and `ANDROID_HOME` (or `ANDROID_SDK_ROOT`) pointing at it.

## Building the app

From the repository root:

```sh
pnpm install
pnpm --filter @caotang/web build:mobile                # the studio and the two account pages -> apps/desktop/dist-mobile
pnpm --dir mobile exec cap sync android                # copies dist-mobile into the Android project
cd mobile/android && ./gradlew assembleDebug           # Windows: .\gradlew.bat assembleDebug
```

The APK is `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. Install it on a running emulator or a device with:

```sh
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

`cap sync` reads `mobile/capacitor.config.ts`, whose `webDir` is `../apps/desktop/dist-mobile`, so the web build has to
exist first. It refreshes `mobile/android/app/src/main/assets/public` and the generated Gradle includes, and leaves the
hand-written files below alone.

## What is generated and what is written by hand

`mobile/android/**` was generated once by `capacitor add android` and is committed. **Do not run `cap add android` again**:
it would overwrite the project. The parts written by hand, and the ones to keep true:

| File | What it holds |
| --- | --- |
| `android/variables.gradle` | the SDK floors (min 29, compile 37, target 36) and the AndroidX versions |
| `android/app/build.gradle` | the version name and code read from `mobile/package.json`, and `assets.srcDirs` for the transport policy |
| `android/app/src/main/AndroidManifest.xml` | the Custom Tabs queries, the file provider and the backup rule |
| `android/app/src/main/res/xml/file_paths.xml` | the one directory the app's file provider may serve: `cache/file_out/out/`, where a per-share copy is written before it is handed to a share sheet (the staging directory `cache/file_out/stage/`, the directory a pending save is persisted in, `cache/file_out/pending/`, and the directory an accepted save's bytes are copied from, `cache/file_out/writing/`, beside it are never served) |
| `android/app/src/main/res/xml/network_security_config.xml` | the app's network policy: cleartext HTTP is refused and only the system's own trust anchors are trusted |
| `android/app/src/main/java/app/caotang/mobile/*.java` | the five plugins and their registration in `MainActivity` |
| `android/LICENSE-ANDROIDX` | the licence text of the AndroidX libraries the app links |

`FileOutPlugin` keeps the four newest share directories under `cache/file_out/out/`, so a receiving app that reads a shared
URI lazily can lose it after four later shares, and it removes any that is older than 24 hours when the app starts.

`mobile/src/**` holds the pure TypeScript twins of the five plugins — the allowlists, the refusal codes and the argument
shapes — and `mobile/test/**` their unit tests, which `pnpm test` runs. `mobile/src/assets/account-http.json` is the account
transport policy: the Java plugin and the TypeScript twin read the same file. `mobile/test/drift.test.ts` reads the Android
plugins as text and fails when the two sides drift apart. It pins the limits both sides declare (the inline body and
inline file limits, and the file-name, external-link, account-origin and session-token limits), the encoded-length
formulas as Java writes them, the guards that apply them — the encoded-length guard before `Base64.decode` in
`FileOut`'s `save` and `share` and in `AccountHttp`'s `request`, and `ExternalLink`'s length guard and address rules —
and the staging rules that leave a live call's body alone and remove a refused stage's bytes. The chunk size is pinned
between the two TypeScript twins only; Java has no chunk size of its own.

## Looking at the running app

WebView debugging is off in an ordinary build. Capacitor's plugin-call logging is off in every build
(`loggingBehavior: 'none'`, because that log carries plugin arguments such as base64 file bytes and sealed values);
attaching an inspector does not turn it on. To open the WebView to an inspector for a local build, set
`CAPACITOR_WEBVIEW_DEBUG=1` before `cap sync`, install the APK, and forward the WebView's devtools socket:

```sh
adb shell pidof app.caotang.mobile
adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>
```

Then open `chrome://inspect` on the same machine, or read `http://127.0.0.1:9222/json` for the page's targets.

## What the app does not do

- It registers no service worker: every asset ships inside the app.
- It makes no network call of its own. A call leaves the device only when the writer configured a model provider, an MCP
  server or an account.
- The account connector — sign-in, unlock, the lease and the offline queue — is issue #1196, and the signed bundle and the
  store listing are #1197. No keystore belongs in this repository.