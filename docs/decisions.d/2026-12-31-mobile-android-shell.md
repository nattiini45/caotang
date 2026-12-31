---
section: Distribution and licensing
---

- The store app for phones is **Capacitor 9** around the same web build. This supersedes the delivery order of 2026-10-22 ("Tauri 2 mobile for store distribution and OS keystore only if the PWA falls short; Capacitor only if Tauri mobile blocks"): the desktop shell moved to Electron on 2026-11-05, so there is no desktop Rust crate for a mobile shell to share and the reason for preferring Tauri is gone. The installable PWA still ships first, because it needs no store account; Android is the first store target and iOS is the same project later. [mobile.md] [delegated 2026-12-31]
- The Android app is one app with two kinds of project: local projects on the device, and account projects reached through the same connector protocol the desktop shell uses (`/v1/auth/desktop/*`, `DESKTOP_CONNECTOR=enabled`). Connecting an account never uploads a local project. The session and the remembered account key live in the Android Keystore; provider keys stay in the page's vault until a native egress port exists. [mobile.md §3.2, §5] [delegated 2026-12-31]
- The Android project lives in `mobile/` at the repository root, because it holds binary files and `test/searchable-sources.test.ts` refuses control bytes under `packages`, `apps`, `test` and `e2e`. [mobile.md §3] [delegated 2026-12-31]
