# Mobile — the Android app and the installable web app

> Status: **specified; the web app's phone layout and the installable web app (PWA) are built, the Android shell and the store release are not.** The narrow layout below 960 px (drawer, bottom sheet, "Open on desktop" notices) shipped in #312/#364 and is unchanged by this spec, and the web build now emits the manifest, icons and service worker of §7. This file is the contract for an Android app that wraps the same web build, works with no server, and can connect to a Caotang account server. The epic is #18; the hosted instance is #17.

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

The `mobile` mode is measured like the web build: `tools/check-bundle-size.mjs` gains a `dist-mobile` pass with the web budgets, plus a first-load allowance for the bridge and the Capacitor runtime, recorded as a measurement when the mode first builds.

### 3.2 What the shell adds to the page

A native host is present when `window.Capacitor` is. Two globals are installed, and only where they belong:

- `window.caotangAccount` — the `AccountBridge` of [account-contract.cts](../../apps/desktop-shell/src/account-contract.cts), **in the account document only**. The studio frame and the local app never see the account session.
- `window.caotangDesktop` with `version: 9` and **only** an `os` namespace, in the local app. Every other port is absent, so `nativeFoldersAvailable()`, `nativeEgressAvailable()`, the desktop key vault and stdio MCP all answer "no host" and the studio degrades to the browser studio ([app/desktop-bridge.ts](../../apps/desktop/src/app/desktop-bridge.ts)).

| Port | On Android | Consequence |
|---|---|---|
| `folders` | absent | No folder projects; `.caotang` bundles and imports are the file story. The "Open a folder…" row already hides itself without `showDirectoryPicker`. |
| `os.saveFile` | present | Exports and bundles go to the Android share sheet or the Files app (§6.2). |
| `os.accountProjects`, `onAccountProjects`, `openAccount` | present | Home lists account projects; opening one navigates to `account/index.html` (§5). |
| `os.timeZone` | present | The device's zone, as on desktop. |
| `net` (egress) and `vault` | absent in this milestone | Provider keys stay in the page's IndexedDB vault under a non-extractable WebCrypto key, the browser posture ([provider-gateway.md](provider-gateway.md) §7). Moving them to the Android Keystore needs the egress port that attaches a host-held key, and ships as its own change. |
| `mcp`, `stdio` | absent | Remote MCP servers only, as in a browser tab. |

## 4. Native plugins

The Android project carries one Capacitor plugin package of its own, in `mobile/android/app/src/main/java/app/caotang/mobile/`, registered from `MainActivity`. No third-party plugin is added for anything below.

| Plugin | Methods | What it holds |
|---|---|---|
| `SecureStore` | `put`, `get`, `delete`, `has` | Android Keystore AES-256-GCM, one key per entry name, values sealed with a fresh nonce. Holds the account session and the remembered account key, keyed by account origin. Nothing else. |
| `AccountHttp` | `request`, `abort` | The scoped transport of [hosted.md](hosted.md) §2.8: pinned HTTPS origin, allowlisted paths and headers, no redirects, no credential headers back to the page, a 64 MiB body limit. The session cookie lives here, never in the page. |
| `ExternalLink` | `open` | Android Custom Tabs, for the sign-in approval page and for links a card opens. |
| `FileOut` | `save`, `share` | Writes bytes to the app's cache and hands them to the Files app or a share sheet through a content URI. |
| `AppNav` | `goto`, `back`, `onBack` | Moves the WebView between the app entry and the account entry, and reports the hardware back button. |

Each has a TypeScript twin under `mobile/src/` that is pure and unit-tested (allowlists, refusal codes, argument shapes); the Java side is exercised on an emulator (§9).

## 5. The account connector on Android

The desktop connector is device-agnostic and the server already implements it (`packages/sync-server/src/auth.ts`, `DESKTOP_CONNECTOR=enabled`, `/v1/auth/desktop/{start,approve,redeem,cancel}`). The Android app speaks the same protocol; nothing about the server changes.

1. **Sign in.** The account document asks the bridge to `begin(origin)`. The native side creates a 32-byte verifier, posts its SHA-256 challenge to `/v1/auth/desktop/start`, and opens the approval page (`origin` plus the signed connection descriptor) in Custom Tabs. The writer approves in the browser and matches the eight-character code shown in the app. The app polls `check()` (redeem) every two seconds until it is approved, expired or cancelled.
2. **Session.** The session cookie stays in `AccountHttp`. The page addresses the server only through `request()`, which refuses any path outside `/v1/projects/…`, `/v1/account/…` and the connector routes, and any header outside the allowlist.
3. **Unlock.** The account document runs Argon2id in its worker, unwraps the master key and the project key, and hands the studio frame a **non-extractable** `CryptoKey` by `postMessage` — the handoff [app/hosted-receiver.ts](../../apps/desktop/src/app/hosted-receiver.ts) validates. "Remember this device" seals the recovery-key text in `SecureStore`.
4. **Projects.** The account document publishes names and ids to the local app through `AppNav`; the local app shows them under **Account projects**, exactly as the desktop shell does. Opening one navigates to the account entry, which frames the studio.
5. **Lease and queue.** The lease controller, the batched save, the offline queue in `localStorage` and the rollback marks are the ones the desktop connector uses; a held batch is sent when the connection returns, and a conflict still needs the writer's consent. An account scope includes the origin, so two servers never share a working copy.
6. **Sign out.** Removes the sealed session and the remembered key from `SecureStore`, then posts `/v1/auth/logout`. When the server does not confirm, the app says so and offers **Sign out everywhere**.

A writer who never connects an account never loads the account entry, and no network call is made.

## 6. What the shell adds to the phone

1. **Back.** The hardware back button and the back gesture go through `AppNav.onBack`. The page keeps a history entry for each open narrow panel, dialog and account project, and pops it; when nothing is open, the app asks before leaving a project with unsent edits and otherwise moves to Home or closes. This is new behaviour in the web app too, so a browser gets the same back behaviour.
2. **Files out.** `FileOut.save` and `FileOut.share` replace the `a[download]` of a `blob:` URL, which an Android WebView does not save. Bundle export, Markdown and plain-text export, usage CSV and the trace export all go through it; the dialog says where the file went.
3. **Files in.** `<input type="file">` keeps working through the WebView's file chooser; no plugin is needed.
4. **Links.** A card that opens a URL asks `ExternalLink`; the app never navigates the WebView to a remote page.
5. **Keyboard and safe areas.** The app draws behind the system bars with `viewport-fit=cover`; the existing safe-area rules and the visual-keyboard rule of the Modern shell apply unchanged. Classic's narrow editor gains the same visual-keyboard hook the Modern shell already has.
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
