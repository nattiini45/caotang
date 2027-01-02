---
section: Added
---

- Caotang for Android is an installable app: the Capacitor shell in `mobile/` builds a debug APK that opens local projects with no account and no network, asks for persistent storage when a project opens, and hands a compiled file or a project bundle to the Files app or a share sheet (#1195).
- The web app has a mobile build mode (`pnpm --filter @caotang/web build:mobile`) that writes the studio and the two account pages into `dist-mobile`, each with its own content policy, and the bundle-size gate measures that build with two numbers of its own (#1195).
- On Android a project bundle, a compiled export, the usage CSV, the trace export and the timeline's *Save image* go to the Files app or a share sheet instead of the browser's download; a bundle keeps the name the writer gave it, a file that was not written is never announced as saved, and a file too large for the app to save says so instead of offering another try (#1195).
- The phone's Settings offers no system-tray choice, because the app has no tray and no window to close (#1195).
- The phone offers no folder projects, because the app's browser cannot show a folder picker; a project bundle or an import is the way in (#1195).