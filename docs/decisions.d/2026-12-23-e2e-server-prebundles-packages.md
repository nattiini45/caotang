---
section: Distribution and licensing
---

- The dev server the end-to-end suite starts pre-bundles the app's workspace packages (`CAOTANG_E2E_SERVER=1`, set by `playwright.config.ts`); `pnpm dev` still serves their source. Why: every test loads the app afresh, and Firefox pays for each module request in its main process; splitting large files into many had taken a page load from 973 requests to 1,313 and the Firefox suite about 25% longer; the production build is unaffected. Pre-bundled, a load asks for under 500. [delegated 2026-12-23]
