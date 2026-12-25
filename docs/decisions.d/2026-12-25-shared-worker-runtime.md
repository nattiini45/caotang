---
section: Distribution and licensing
---

- The sync-server Worker suites `account-mode`, `storage`, `server`, `quota`, `accounts`, `project-lease` and `project-records` share one Miniflare runtime per file instead of booting one per case, each case re-deploying the worker through `setOptions` with a fresh D1 database name, R2 bucket name and Durable Object `unsafeUniqueKey` so its state stays its own; a case that needs two differently-configured runtimes at once still gets a real extra instance. The per-case boot was what timed the files out on Windows, so `CAOTANG_SKIP_WORKER_SUITES`, the Windows step names that listed the exclusions and the exclusions themselves are gone from ci.yml, desktop-release.yml, vitest.config.ts and AGENTS.md (#815, closing #820's stopgap), and the ci-gate guard now asserts no leg sets the flag. [delegated 2026-12-25]
