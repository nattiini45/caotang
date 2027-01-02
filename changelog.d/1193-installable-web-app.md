---
section: Added
---

- The web app installs as a standalone app: a manifest with the Caotang icons, a service worker that keeps only the built app shell for offline use and nothing else, an update notice with Reload and Dismiss whose Reload switches a waiting newer build in, and `?pwa=off` to unregister the worker and delete its own caches, which also loads the page and the app files it keeps offline from the network so a cached copy that no longer opens can be recovered from (#1193).
