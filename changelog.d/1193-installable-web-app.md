---
section: Added
---

- The web app installs as a standalone app: a manifest with the Caotang icons, a service worker that keeps only the built app shell for offline use and nothing else, an update notice with Reload and Dismiss whose Reload switches a waiting newer build in, and `?pwa=off` to unregister the worker and delete its own caches (#1193).
