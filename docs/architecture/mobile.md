# Mobile — the Android app and the installable web app

> Status: **specified; the web app's phone layout, the installable web app (PWA) and the Android shell are built; the account connector and the store release are not.** The narrow layout below 960 px (drawer, bottom sheet, "Open on desktop" notices) shipped in #312/#364 and is unchanged by this spec, the web build now emits the manifest, icons and service worker of §7, and the Capacitor shell and its native plugins (§3, §4) wrap that build. This file is the contract for an Android app that wraps the same web build, works with no server, and can connect to a Caotang account server. The epic is #18; the hosted instance is #17.

## 1. Scope

An Android app, **Caotang**, that a writer installs from Google Play. It opens the same projects as the browser app and the desktop app, stores them on the device, and — when the writer wants it — connects to an account server (the hosted instance or a self-hosted one) so a project follows them between phone and computer.

**Goals**

- The app is useful with no account and no network: local projects, imports, exports, the agent against a provider the writer configures.
- Connecting an account is optional, and connecting one never uploads a local project by itself.
- No plaintext leaves the device: an account project's files are sealed before they are sent, exactly as on the desktop connector ([hosted.md](hosted.md)).
- Nothing the phone cannot do fails silently: every desktop-only surface says so in words ([app/narrow-model.ts](../../apps/desktop/src/app/narrow-model.ts)).
- The browser build and the desktop build keep their behaviour; their suites stay green.

**Not in this milestone**

- iOS. The shell is chosen so that iOS is a second target of the same project, not a second design; nothing here is built for it yet.
- Real-time collaboration, passkey (WebAuthn PRF) unlock, provider-key sync, the provider relay: all unchanged from [hosted.md](hosted.md) §1.
- Moving the corkboard, storyboard, dialogue graph, screenplay Pages and PDF, the MCP client, or exports beyond Markdown and plain text onto the phone.

## 2. Decisions this builds on, and the one it amends

Unchanged: local-first; no Caotang server, no accounts and no telemetry *in the local version*; no meters, gates or tiers; the project format is a folder of plain files and every store is one more `ArtifactFs`; the narrow layout and its six "Open on desktop" features; the service-worker rules in [decisions.md](../decisions.md) (same-origin, precache the hashed shell only, never cache provider, MCP or project data, key material or the CJK fonts, an update path and a kill path, no wider CSP).

**Amended** (fragment `docs/decisions.d/2026-12-31-mobile-android-shell.md`): the delivery order of 2026-10-22 said *PWA, then Tauri 2 mobile for store distribution, Capacitor only if Tauri mobile blocks*. The desktop shell moved from Tauri to Electron on 2026-11-05, so there is no desktop Rust crate for a mobile shell to share, and the reason for preferring Tauri is gone. The store app is therefore **Capacitor**, and the PWA still ships first because it needs no store account. See §3.

## 3. The shell

| Part | Choice | Why |
|---|---|---|
| Wrapper | Capacitor 9 (`@capacitor/core`, `@capacitor/android`, `@capacitor/cli`; MIT) | Wraps the existing Vite build unchanged; a standard Gradle project; no Rust toolchain; iOS is the same project later. |
| Web build | `apps/desktop` with a new `--mode mobile` build | One source of truth for the studio. The mode adds the two account entries to the app entry and a small host bridge; it changes no component. |
| Project | `mobile/` at the repository root | The Android project holds binary files (`gradle-wrapper.jar`, icons). `test/searchable-sources.test.ts` refuses control bytes under `packages`, `apps`, `test` and `e2e`, and `site/` and `vendor/` already live outside those roots for the same reason. |
| App id | `app.caotang.mobile` | Distinct from the desktop shell's `app.caotang.desktop`. |
| Platform floor | Android 10 (API 29) minimum, API 36 target | Play requires API 36 for new apps and updates from 2026-08-31; the floor is the standing proposal in decisions.md. |

### 3.1 The build and its three entries

`vite build --mode mobile` writes `apps/desktop/dist-mobile` with three entries:

| Entry | What it is | Content-Security-Policy |
|---|---|---|
| `index.html` | the studio, for local projects | the web app's policy, unchanged (`frame-src 'none'`) |
| `account/index.html` | the account document: sign-in, unlock, the project list, the lease | `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'none'` |
| `account/studio.html` | the studio frame for one account project | the web app's policy, unchanged |

The account document needs `frame-src 'self'` because it frames `./studio.html`, `worker-src 'self'` and `'wasm-unsafe-eval'` because it runs Argon2id in a worker, and only `connect-src 'self'` because every account request goes through the native bridge (§5) rather than the page's own `fetch`. The studio frame keeps `connect-src *`: it is the writer's studio, and provider and MCP calls go straight out as they do on the web.

The `mobile` mode is measured like the web build: `tools/check-bundle-size.mjs` gains a `dist-mobile` pass, `MOBILE_BUDGET`. It is the web budget with two numbers of its own, because the two account entries make every module they reach `$initial`, so the startup layers capture what only the account document needs: `package-shared` 568,444 bytes raw measured (cap 575,000, the measurement plus about 1%) and the entry stylesheet 108,357 bytes (its own `css.entry`, the same 1% margin). The first load measures 1,122.7 kB gzip against the web's 1,131.0 kB ceiling, all JS 11,709.8 kB against 11,845.0 kB and Modern's first load 33.8 kB over Classic's against the 37.0 kB allowed, so no first-load allowance was needed and every other number is the web budget's. A separate build for the account document would keep the app's chunks byte-identical to the web build at the price of a second copy of the app inside the APK (about 1.1 MB gzip), which is why the shared layers stay.

### 3.2 What the shell adds to the page

A native host is present when `window.Capacitor` is. Two globals belong to the shell, and each is installed only where it belongs:

- `window.caotangAccount` — the `AccountBridge` of [account-contract.cts](../../apps/desktop-shell/src/account-contract.cts), **in the account document only**; the studio frame and the local app never see the account session. Nothing installs it in this milestone: the account entries are built and carry their policies (§3.1), and the account document's own bridge is #1196's, so an account entry opened in the app today finds no bridge and behaves as it does in a browser tab without one.
- `window.caotangDesktop` with `version: 9` and **only** an `os` namespace, in the local app. Every other port is absent, so `nativeFoldersAvailable()`, `nativeEgressAvailable()`, the desktop key vault and stdio MCP all answer "no host" and the studio degrades to the browser studio ([app/desktop-bridge.ts](../../apps/desktop/src/app/desktop-bridge.ts)). The `os` namespace answers `tray: false`, because a version number cannot say which parts of the desktop shell a host has, and the app has no tray and no window to close.

The build installs the host by putting `apps/desktop/src/mobile/host-entry.ts` before the studio's own entry module, so it is evaluated before `main.tsx` reads the global at module scope. It installs the bridge in the top document only: Capacitor 9 answers a plugin call from the main frame and drops one from a frame, so the account document's studio frame gets no `os` namespace rather than one whose calls never settle. How an account project's studio reaches the host — the account document lending `os` and `AccountHttp` over same-origin `postMessage`, or the account studio not being framed at all — is #1196's to decide. The frame never gets `window.caotangAccount`, which the account document installs for itself.

| Port | On Android | Consequence |
|---|---|---|
| `folders` | absent | No folder projects; `.caotang` bundles and imports are the file story. |
| `os.saveFile` | present | Exports and bundles go to the Android share sheet or the Files app (§6.2). |
| `os.downloadsFiles` | `false` | The WebView saves no `blob:` download, so the studio asks `os.saveFile` for every file it would otherwise download (§6.2). A host that leaves it out keeps the browser's download, so the desktop shell is unchanged. |
| `os.folderPicker` | `false` | The WebView answers `showDirectoryPicker` and then refuses the request with no picker on screen, so `folderAccessSupported()` answers no and the "Open a folder…" row hides itself. A host that leaves it out keeps the browser's picker, so the desktop shell is unchanged. |
| `os.tray` | `false` | The app has no tray and no window to close, so `canSetCloseToTray()` answers no and the desktop's tray setting is not offered. A host that leaves it out keeps the setting, so the desktop shell is unchanged. |
| `os.accountProjects`, `onAccountProjects`, `openAccount` | present, and answering that no account is connected | Home shows no account section until the connector publishes (#1196). `openAccount` moves the WebView to `account/index.html` (§5). |
| `os.timeZone` | present | The device's zone, as on desktop. |
| `net` (egress) and `vault` | absent in this milestone | Provider keys stay in the page's IndexedDB vault under a non-extractable WebCrypto key, the browser posture ([provider-gateway.md](provider-gateway.md) §7). Moving them to the Android Keystore needs the egress port that attaches a host-held key, and ships as its own change. |
| `mcp`, `stdio` | absent | Remote MCP servers only, as in a browser tab. |

## 4. Native plugins

The Android project carries one Capacitor plugin package of its own, in `mobile/android/app/src/main/java/app/caotang/mobile/`, registered from `MainActivity`. No third-party plugin is added for anything below.

| Plugin | Methods | What it holds |
|---|---|---|
| `SecureStore` | `put`, `get`, `delete`, `has` | Android Keystore AES-256-GCM, one key per entry name, values sealed with a fresh nonce. Holds the account session and the remembered account key, keyed by account origin, and any other entry a caller names; the reserved session family is refused to every caller, so no other name can read, overwrite or delete it. `delete` checks the two removals apart and refuses `unavailable` when neither the sealed value nor its key is confirmed gone, so a deletion is never reported for an entry that could still be read after a restart. |
| `AccountHttp` | `configure`, `session`, `clearSession`, `stage`, `request`, `abort` | The scoped transport of [hosted.md](hosted.md) §2.8: a pinned HTTPS origin, allowlisted paths and headers, no redirects, no credential headers back to the page, a 64 MiB body limit. `configure` pins the origin and loads that origin's sealed session, `session` says whether one is held, `clearSession` drops it, `stage` carries a body larger than one call may hold, and `abort` ends a call and deletes what it staged. The session cookie lives here, never in the page. |
| `ExternalLink` | `open` | Android Custom Tabs where a browser on the device offers them and the platform's own browser otherwise, for the sign-in approval page and for links a card opens. It refuses anything that is not a plain `http` or `https` address, and answers `opened: false` when nothing on the device can open it. |
| `FileOut` | `stage`, `save`, `share`, `discard` | Writes bytes to the app's cache and hands them to the Files app or a share sheet through a content URI. `stage` carries a file larger than one call may hold, `discard` removes a staged file the page no longer wants, and the app's file provider serves only `cache/file_out/out/`, the per-share copies; the staging directory beside it, the directory a pending save is persisted in and the directory an accepted save's bytes are copied from are never served. A `.caotang` bundle is handed over as `application/octet-stream`, because the Files app appends `.zip` to a document whose media type says `application/zip` and the bundle must keep the name the writer gave it. |
| `AppNav` | `navigate`, `back`, and the `back` event | Moves the WebView between the app entry and the account entry, and reports the hardware back button. The method is `navigate` because `goto` is a Java keyword. |

A body or a file crosses the bridge as base64 in one JSON string, so each plugin refuses one larger than its inline limit — 1 MiB for a request body, 8 MiB for a file — and the caller stages it in chunks and sends it by id. An account request's path is matched as the address writes it, so a dot segment or an encoded separator is refused rather than resolved into a path the policy allows.

A stage a live call owns is left alone: a second `stage` or `request` with the same id is refused without touching the bytes the live call is sending or the copy an open Save dialog is about to write. A stage that fails for any other reason removes what its earlier chunks wrote, so a refused file does not wait in the cache until the next launch. A staged chunk is measured on its encoded length, so a string longer than the limit is refused before anything is decoded; one inside the limit that still decodes to more than a chunk is refused on its decoded length. `discard` follows the ownership rule: an id owned by a pending save (its picker open or restored), by a share copy in flight or by a save being set up is refused `unavailable` and nothing it holds is deleted; only an unclaimed staged id is removed, and that answers `{ discarded: true }`.

A save is persisted before the picker opens — its bytes in a private source file and its name, media type and size beside them, in a directory of its own under `cache/file_out/pending`, for an inline body and a staged one alike — so an activity the platform destroys while the picker is in front still writes the file the writer accepted when it is recreated. Each save owns that directory and only ever removes it, so a call still running on a destroyed instance can neither take the place of a recreated activity's save nor remove its files; a destroyed instance admits no new save and writes nothing. A pending save whose picker was never started leaves the cache when its instance is destroyed. A pending save a later launch reads back, whose picker can no longer be in front, is superseded by the writer's next `save`, which releases its bytes and its claim; one that is never superseded is pruned after 24 hours. A result that arrives for a pending save that has been superseded writes nothing and leaves the newer save alone. Once a destination is accepted, the save's bytes are moved out of that restorable slot into a directory of their own and the pending's own directory leaves the disk in the same step, so an activity recreated while the copy runs can neither replace those bytes with another save's nor remove them; a directory an earlier instance is still copying from is never pruned, and one whose process ended is removed at the next launch. A share's copy is kept across a restart — the newest few, none older than 24 hours — so a chooser's read grant still resolves when the receiving app opens it after the sending activity was recreated. When the activity is gone before the picker opens, or the plugin's own workers are shut down, `save` and `share` refuse `unavailable` and leave nothing behind: the pending save removed, a staged body removed, the claim released.

Each has a TypeScript twin under `mobile/src/` that is pure and unit-tested (allowlists, refusal codes, argument shapes); the Java side is exercised on an emulator (§9).

Capacitor's own log of plugin calls is off in every build (`android.loggingBehavior: 'none'`), because a plugin call's data is file bytes and sealed values; attaching an inspector does not turn it on. `CAPACITOR_WEBVIEW_DEBUG=1` opens the WebView to an inspector for a local build and does nothing else, and a release build whose generated `capacitor.config.json` opens the inspector or leaves the log on fails instead of shipping it. Capacitor's built-in `CapacitorHttp` and `CapacitorCookies` are disabled, so the only way out of the app is `AccountHttp`, `ExternalLink` and the page's own `fetch`.

## 5. The account connector on Android

The desktop connector is device-agnostic and the server already implements it (`packages/sync-server/src/auth.ts`, `DESKTOP_CONNECTOR=enabled`, `/v1/auth/desktop/{start,approve,redeem,cancel}`). The Android app speaks the same protocol; nothing about the server changes.

1. **Sign in.** The account document asks the bridge to `begin(origin)`. The native side creates a 32-byte verifier, posts its SHA-256 challenge to `/v1/auth/desktop/start`, and opens the approval page (`origin` plus the signed connection descriptor) in Custom Tabs. The writer approves in the browser and matches the eight-character code shown in the app. The app polls `check()` (redeem) every two seconds until it is approved, expired or cancelled.
2. **Session.** The session cookie stays in `AccountHttp`. The page addresses the server only through `request()`, which refuses any path the transport policy does not name — `/v1/session`, `/v1/account…` and `/v1/projects/…` — and any header outside the allowlist. The connector routes (`/v1/auth/desktop/…`, `/v1/auth/logout`) are the native side's own and are not reachable from the page; they join the policy when #1196 builds the connector.
3. **Unlock.** The account document runs Argon2id in its worker, unwraps the master key and the project key, and hands the studio frame a **non-extractable** `CryptoKey` by `postMessage` — the handoff [app/hosted-receiver.ts](../../apps/desktop/src/app/hosted-receiver.ts) validates. "Remember this device" seals the recovery-key text in `SecureStore`.
4. **Projects.** The account document publishes names and ids to the local app through `AppNav`; the local app shows them under **Account projects**, exactly as the desktop shell does. Opening one navigates to the account entry, which frames the studio.
5. **Lease and queue.** The lease controller, the batched save, the offline queue in `localStorage` and the rollback marks are the ones the desktop connector uses; a held batch is sent when the connection returns, and a conflict still needs the writer's consent. An account scope includes the origin, so two servers never share a working copy.
6. **Sign out.** Removes the sealed session and the remembered key from `SecureStore`, then the native side posts `/v1/auth/logout` (#1196). When the server does not confirm, the app says so and offers **Sign out everywhere**.

A writer who never connects an account never loads the account entry, and no network call is made.

## 6. What the shell adds to the phone

1. **Back.** The hardware back button and the back gesture go through `AppNav`'s `back` event. The page keeps a history entry for each open narrow panel, dialog and account project, and pops it; when nothing is open, the app asks before leaving a project with unsent edits and otherwise moves to Home or closes. This is new behaviour in the web app too, so a browser gets the same back behaviour.
2. **Files out.** `FileOut.save` and `FileOut.share` replace the `a[download]` of a `blob:` URL, which an Android WebView does not save. The host says it has no downloads with `os.downloadsFiles: false`, and the studio's `saveDownloadedFile` then asks `os.saveFile` for a file it would otherwise download; a host that says nothing keeps the browser's download, so the desktop shell is unchanged. Bundle export, Markdown and plain-text export, usage CSV, the trace export and the timeline's *Save image* all go through it; the dialog says where the file went, and a file that was not written is never announced as saved. A file the app cannot stage is refused as `too-large`, and the studio says the file is too large to save rather than offering to try again. A file larger than one call may hold is staged in chunks, and the host checks every chunk against the plugin's own count: a stage that answers anything but the size it should now hold is discarded and the save is refused as `unavailable`, so a file that lost a chunk under storage pressure is never announced as saved. When the app cannot say whether the file was written, the notice says an incomplete file may be left where the writer chose; only a refusal before the write says nothing was written. A name the app generates is fitted to the picker's own name rule before anything is staged — a plain name of at most 120 units, no leading dot, no control character or separator — so a long project name keeps its extension and a project whose name starts with a dot can still save its timeline picture; a name the picker already takes comes back unchanged. The files that still use the page's own download — the activity log, the writing history, a prompt pack, a session export and a run log — arrive with #1194. The account project's export copy is the desktop shell's recovery path and is not reachable in the app until #1196.
3. **Files in.** `<input type="file">` keeps working through the WebView's file chooser; no plugin is needed.
4. **Links.** A card that opens a URL asks `ExternalLink`; the app never navigates the WebView to a remote page.
5. **Keyboard and safe areas.** The window draws behind the system bars, and the page's `viewport-fit=cover` decides who clears them: from WebView 140 the insets reach the page, which draws behind the bars and clears them with its existing safe-area rules; on an older WebView the shell pads the WebView by the system-bar insets instead, so the page never sits under the clock. The keyboard resizes the page either way, and the visual-keyboard rule of the Modern shell applies unchanged. Classic's narrow editor gains the same visual-keyboard hook the Modern shell already has.
6. **Storage.** On first open the app asks for `navigator.storage.persist()`, and the existing storage banner stays the answer when the platform refuses it. The app does not rename IndexedDB `caotang-app`.
7. **Offline.** Everything local keeps working with no network; provider calls fail with the existing message. Nothing is queued for a provider.

## 7. The installable web app (PWA)

The **web** build (`apps/desktop/dist`, not the mobile mode) gains these, through `tools/vite-plugin-pwa.mjs`:

- a web app manifest (`manifest.webmanifest`) with `display: standalone`, the existing icon set — `icons/icon-192.png`, `icons/icon-512.png` and a maskable `icons/icon-maskable-512.png`, rasterised from `site/favicon.svg` by `apps/desktop/src/pwa/rasterise-icons.mjs` and kept as base64 text in `apps/desktop/src/pwa/icons.json` (a binary file under `apps/` is refused by `test/searchable-sources.test.ts`) — and `id`, `start_url` and `scope` under `CAOTANG_BASE`;
- in `index.html`, only a manifest link and a `theme-color` meta tag more than the build already emits; the Content-Security-Policy is not widened;
- a service worker (`sw.js`, the committed `apps/desktop/src/pwa/service-worker.js` prefixed with the build's constants) that precaches the hashed app shell and nothing else: `index.html`, the manifest, the icons and the hashed assets `index.html` names. It never caches provider, MCP or project data, key material, or the CJK or emoji font files (2.0 MB common, 10.7 MB full). The build refuses a precache list that names a font file, a source map, an unhashed asset or a file the build did not emit. Every install request is a `Request` with `cache: 'reload'`, so a host's HTTP cache (GitHub Pages caches `index.html` for ten minutes) cannot store an old page beside the new hashed assets. The cache name carries a digest of the manifest, the precache list and the built page's bytes (`caotang-shell-<12 hex>`), so a change to any of them — including an edit to `index.html` that leaves every href and the manifest alone — gives a new cache name and the new build's activate step deletes the previous cache; activate also prunes anything that is not in the list. Only precached shell URLs are answered from the cache, for same-origin `GET` requests, with navigations to the start URL or `index.html` served the cached page; every other request, and every cross-origin request, goes to the network untouched, and no handler ever adds an entry;
- install never calls `skipWaiting()`: a newer worker waits while an older one still controls open pages, and `activate` calls `clients.claim()`, so a first install claims the page it was installed from;
- an update path: the page registers `sw.js` under the base with `updateViaCache: 'none'` and shows a notice that says a newer version is ready, with **Reload** and **Dismiss**, when a worker that replaces the page's controller finishes installing or is already waiting beside one. **Reload** closes the notice, posts `caotang-pwa-skip-waiting` to the waiting worker, and reloads the page onto the new shell when `controllerchange` arrives; with no waiting worker (the new worker has already activated) it reloads at once. A writer who ignores the notice keeps the page and its old shell; the waiting worker activates once every tab or window of the app is closed, and the next visit opens the newer build;
- a kill path: opening the app with `?pwa=off` in the query (or calling `killServiceWorker()`) posts `caotang-pwa-kill` to the active, waiting and installing workers, unregisters every registration and deletes every `caotang-shell-*` cache; the worker unregisters itself and deletes its caches on that message, after letting an install already in flight settle so its `cache.addAll` cannot put a cache back after the sweep. A later visit without the query registers a fresh worker again;
- a test (`test/pwa.test.ts`) that plants a project file, a provider response and a font URL in the cache and fails when the worker keeps any of them. It runs the emitted worker in a `node:vm` stand-in for the ServiceWorkerGlobalScope, and runs `register.ts` and `notice.ts` against a stand-in DOM and a fake service-worker container; none of the stand-ins is a browser.

`tools/vite-plugin-pwa.mjs` defines `__CAOTANG_PWA__` true for the web build only and false in every other build, and `apps/desktop/src/main.tsx` calls `registerServiceWorker()`, which does nothing when that flag is false, the browser has no service workers, the page is not top-level (`window.top !== window`) or its protocol is not `http:` or `https:`. The Capacitor build (`--mode mobile`) and the desktop account build (`--mode native-account`) emit no manifest, no icons and no worker and register nothing: the assets ship inside the app. The desktop shell (`apps/desktop-shell`) loads the same web build over `app://caotang/` and so registers no worker; its `app://` handler serves the built `manifest.webmanifest` and the three `icons/icon-*.png` files, so the page's manifest link does not 404 there.

## 8. Release

| Item | What it is |
|---|---|
| Artifact | A signed Android App Bundle (`.aab`), `targetSdk 36`, `minSdk 29`, version name and code from `mobile/package.json`. |
| Signing | Play App Signing with an upload key. The upload keystore is **never** in the repository: CI reads it from secrets, and `mobile/scripts/make-upload-keystore.mjs` writes one to a git-ignored path for a local build. |
| CI | A job in `.github/workflows/ci.yml` builds the mobile web mode and assembles a debug APK on every pull request; `.github/workflows/android-release.yml` builds and signs the bundle on a tag and uploads it as an artifact with `retention-days` ≤ 7. |
| Store listing | Icon 512×512, feature graphic 1024×500, phone screenshots (and tablet screenshots), short and full description, category, contact address, and the privacy policy URL. All of it is generated into `mobile/store/` by a script, from files in the repository. |
| Privacy | A privacy policy page at `caotang.app/privacy` (static, no JavaScript, in the landing page's build) and the same policy inside the app under Settings › About. The Data safety form, the content rating questionnaire, the target-audience and ads declarations, and the health and financial declarations are answered from one file in the repository (`mobile/store/declarations.md`) so the answers and the app cannot drift. |
| Owner gates | The Play developer account, its fee, identity and device verification, the upload keystore secret, the closed test (12 testers, 14 days) before production, and the upload itself. |

## 9. Proof

- **Unit.** The pure parts: the mobile bridge's allowlists and refusals, the back-stack model, the manifest and service-worker rules, and the registration and update-notice paths against a stand-in DOM and fake service-worker container (`test/pwa.test.ts`), the release metadata (`mobile/test/**`, added to `vitest.config.ts`).
- **Browser.** The existing phone specs (`e2e/mobile-shell.spec.ts`, `e2e/modern-mobile-shell.spec.ts`, `e2e/phone-reading-writing.spec.ts`, `e2e/home-settings-phone.spec.ts`, `e2e/modern-phone-layout.spec.ts`) plus new ones for the back button, the file-out path and the account entry. Chromium emulation only: it says nothing about a real keyboard, IME or storage eviction, and the specs say so.
- **Android.** An emulator (API 36, x86_64) installs the built APK and runs the writer's path: open a local project, write, export a bundle to the Files app, connect a fake account server, unlock, edit an account project offline, reconnect and see the save land. Screenshots and logcat are the evidence.
- **Not proven here.** A physical phone, a real browser's service-worker install, update, waiting-worker timing and cache eviction, a real HTTP cache and real DOM behaviour (the worker, registration and notice are exercised in stand-ins), a real Play review, and a real account server.

## 10. What the phone does not do

The six "Open on desktop" features of the narrow layout (corkboard, storyboard, dialogue branch graph, screenplay Pages and PDF, MCP & tools, exports beyond Markdown and plain text), folder projects, stdio MCP, and the desktop's native menus. Each says so in words; none fails silently. The user guide's mobile section lists them.

## 11. Open points for the owner

1. The Play developer account and its fee; the upload keystore; the closed test before production.
2. Whether the account server the app connects to by default is the hosted instance, or whether the app ships with no default origin and the writer types one (the desktop shell ships with none).
3. Whether provider keys should move to the Android Keystore in this milestone, which needs the native egress port (§3.2).
