---
section: UI and accessibility
---

- The installable web app and its service worker are built (#1193, [mobile.md](architecture/mobile.md) §7), so the status parenthetical of the 2026-10-22 mobile line reads: the narrow layout, the PWA, the service worker and the Android shell (Capacitor, #1195) are built; the account connector and the store release are specified, not built. The web build emits `manifest.webmanifest`, the three icons and `sw.js`, which precaches only the hashed app shell — never provider, MCP or project data, key material or the CJK and emoji font files — under a cache name that carries the worker's own scope and the build's version, installing only files whose digest is the build's own, with a writer-driven update notice, a `?pwa=off` kill path that touches only this app's registration and caches, and no wider CSP; the desktop shell's `app://` handler serves the manifest and the icons but never the worker. [delegated 2027-01-01]
