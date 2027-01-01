# AGENTS.md — Caotang

Caotang is a **local-first writing studio** for long-form work: novels and other long fiction first, and the scripts and serials a writer makes from them — screenplays, comics, podcasts, narrated video and newsletters. It is a browser app where the manuscript lives on your own machine (a project folder or the browser), an AI agent works in it under your approval, and a compile step exports Word, EPUB, Markdown, Fountain, Ink and storyboards. Pictures, comics, a timeline and interface languages are built; web publishing is specified and not built, and AV scripts are built through their model, parser, episode view and reading exports; `docs/ROADMAP.md` says which.

There is **no backend server, no account, no telemetry**. The app is static files; the model provider is the only network dependency, plus any MCP server you connect yourself.

## Stack

| Part | Stack |
|---|---|
| Workspace | pnpm monorepo (`pnpm@12.9.1` pinned in the root `packageManager` field), `corepack enable` |
| Node | `^22.19.0 \|\| ^24.0.0 \|\| >=26.0.0` — **CI tests Node 22.19.0 and 24; the whole gate runs on 24 and the floor proof on 22.19.0; Node 26 is allowed but not covered** |
| Language | TypeScript `^6.0.3` (strict) |
| App | React `19.3`, Vite `8.3.3` (rolldown/oxc, not esbuild) |
| Unit tests | Vitest `5.0.3` (node environment) |
| E2E | Playwright `1.63` (Chromium, Firefox and WebKit on pull requests; Firefox and WebKit nightly) |
| Lint | ESLint `9` + typescript-eslint |

Workspace globs (`pnpm-workspace.yaml`): `apps/*`, `packages/*`, `vendor/*`, `mobile`, `site`.

## Setup

On Node 22, first run `npm install --global corepack@0.34.3`; Node 22.12's bundled Corepack 0.29.4 could not verify pnpm 12.9.1's current signing key.

```sh
corepack enable          # uses the pnpm version pinned in package.json
pnpm install
pnpm dev                 # the app at http://127.0.0.1:5173
```

A Chromium-based browser (Chrome, Edge, Brave, Arc) is needed for the end-to-end suite and for **folder** save/access — other browsers only get in-browser projects and `.caotang` bundles.

## Commands

```sh
pnpm verify              # lint + typecheck + unit tests — the pre-PR gate
pnpm lint                # eslint .
pnpm typecheck           # pnpm -r typecheck && tsc --noEmit -p tsconfig.json
pnpm test                # vitest run
pnpm test:watch          # vitest
pnpm test:node-floor     # the suites whose subject runs in Node itself (the Node floor leg of CI)
pnpm test:e2e            # playwright test (needs a Chromium install)
pnpm build               # → apps/desktop/dist/
pnpm --filter @caotang/web preview   # serves the built app on :4173
pnpm --filter @caotang/web dev       # dev server on :5173

pnpm --filter @caotang/web build:mobile   # the studio and the two account pages → apps/desktop/dist-mobile
pnpm --dir mobile exec cap sync android   # copies dist-mobile into the Android project (mobile/README.md has the rest)

pnpm exec playwright install chromium     # once per machine

pnpm --filter @caotang/mcp-server build   # → packages/mcp-server/dist/caotang-mcp.mjs
pnpm --filter @caotang/mcp-server run pack # → caotang-mcp-0.1.0.mcpb

node tools/third-party-notices.mjs --write   # regenerate THIRD-PARTY-NOTICES.md

node tools/build-site.mjs                    # the landing page → site/dist/
node tools/check-site-size.mjs               # the landing page's HTML, CSS and asset caps, and no JavaScript
```

Gotchas that bite:

- `pnpm verify` does **not** run the pure model specs in `e2e/unit/` — they are Playwright specs, so they run under `pnpm test:e2e`.
- `pnpm test:e2e` starts its own dev server, and a second preview server on **dev port + 1000**. Set `CAOTANG_E2E_PORT` (and `CAOTANG_E2E_PREVIEW_PORT`) when running a second checkout beside another.
- **Do not add `onlyBuiltDependencies` to `pnpm-workspace.yaml`** naming a package that is not installed. `test/toolchain-floor.test.ts` asserts every allowlist entry is actually present, so an orphan entry fails that test. The allowlist belongs in `pnpm-workspace.yaml` — pnpm 12 reads it from there, not from the `pnpm` block in `package.json`, and an entry left in `package.json` makes pnpm 12 fail the install with `ERR_PNPM_IGNORED_BUILDS`. Vite 8 bundles with rolldown/oxc, so `esbuild` no longer resolves anywhere in the tree — that is why the allowlist is empty.
- `pnpm build` writes `THIRD-PARTY-NOTICES.md` into `apps/desktop/dist/`. A test fails when the committed copy drifts from the lockfile — regenerate it with the tool above whenever a dependency changes.
- `@capacitor/cli` declares Node 24 and up, which the engine-strict Node 22 install refuses; `patches/@capacitor__cli@9.2.1.patch` lowers it to the 22 floor, and `test/toolchain-floor.test.ts` fails when an installed package excludes Node 22 without a patch that says why.

## Layout

```
apps/desktop/            the app (Vite + React + TS) → dist/ is build output, never edited by hand
packages/bus/            the command bus — every change goes through it; the test bus under /testing
packages/codex/          codex entries (characters, places, lore, subplots)
packages/coherence/      findings and coherence checks
packages/context/        context assembly for agent requests
packages/csl/            the citation engine for a closed CSL subset (csl.md): CSL-JSON items, the style reader on the shared XML reader, locale terms, refusals by name (no DOM, no third-party dependencies)
packages/crypto/         key hierarchy, sealing, account keys, Argon2id and remember-device for the hosted instance (built; the app does not import it yet)
packages/dialogue/       branching dialogue (Ink)
packages/editor/         the scene editor
packages/editor-audit/   editor audit trail
packages/exporter/       compile/export (docx, epub, md, txt, fountain, fdx, pdf, ink)
packages/furniture/      binder / corkboard furniture
packages/gateway/        provider gateway (profiles, roles, endpoints)
packages/halls/          hall definitions: reading hall.json and halls/index.json with a closed field set and the features' caps (pure)
packages/harness/        the agent harness — its tools and its registry
packages/import-rtf/    the RTF reader every RTF-based import shares (standalone .rtf/.rtfd and Scrivener's content.rtf): bytes → the import block list and its losses; no DOM, no dependencies
packages/ids/           id helpers, canonical JSON, and the shared guards (isRecord, unknownKeys, messageOf, clamp, escapeXml, bytes, crc32, hex, base64, sync SHA-256)
packages/machine/       pure lifecycle steps and typed transition tables; exhaustive checks under /testing
packages/import-read/   the readers every import shares: a namespace-aware XML reader (no DOMParser) and a zip/folder reader over fflate's unzipSync with caps; main thread, Worker and Node; and the plain-text reader (any common encoding, to import blocks)
packages/i18n/          interface locale, formatter locale, cached Intl formatters, collation, bidi isolation, MessageRef (no React, no Lingui)
packages/import-core/   the import block model and the pure chapter and scene splitter every document reader shares (no DOM, no dependencies)
packages/import-captions/ the SRT and WebVTT reader: timed text → cues → one AV script episode with declared durations and its losses (no DOM, no third-party dependencies)
packages/import-table/    the RFC 4180 CSV/TSV reader and its codex/timeline column mapping (no DOM, no third-party dependencies)
packages/import-xlsx/     the SpreadsheetML worksheet reader for table imports: shared strings, cached formula values, number-format dates and sheet choice on the shared zip/XML readers (no DOM, no third-party dependencies)
packages/import-yw7/      the yWriter 7 XML project reader: parts, chapters, scenes, codex rows, dates and losses on the shared XML/text readers (no DOM, no third-party dependencies)
packages/import-novelwriter/ the novelWriter project reader: item tree, heading structure, tags/references, notes and losses on the shared zip/XML readers, written from the published format only (no DOM, no third-party dependencies)
packages/import-scapple/   the Scapple board reader: notes, id-range connections, styles, shapes, embedded images and losses on the shared XML reader (no DOM, no third-party dependencies)
packages/mcp-client/     MCP client (Streamable HTTP)
packages/mcp-server/     Caotang as an MCP server (@caotang/mcp-server)
packages/pdf-fonts/      what both PDFs share for their fallback fonts (byte checks, fontkit, CID writer, emoji)
packages/pictures/       the picture registry's pure parts: the record, usesOf, assets/ file names, the import pipeline (GPS strip, hash)
packages/remote-store/   ArtifactFs over an encrypted remote blob store for the hosted instance, with the HTTP blob client (built; the app does not import it yet)
packages/screenplay/     Fountain screenplay model
packages/script/         the AV script: the linear timed script model, its parser, line ids and runtime totals (pure)
packages/scan/           the deterministic continuity scan as a library, for a writer's own CI (@caotang/scan); the `caotang scan` command is in packages/cli
packages/sdk/            run the agent from Node against a project folder (@caotang/sdk); owns the Node folder session the MCP server shares
packages/extensions/     declarative extension bundles: the manifest and bundle readers, the pin, the install-card model and the known-bad list (no store, gateway, vault, DOM or eval)
packages/skills/         Agent Skills folders: the SKILL.md reader, the caps, the review pin, the model's catalog
packages/store/          the project store and the manifest; fixtures, the store's test bus and test stores under /testing (never imported by the app)
packages/storyboard/     shot cards and animatics
packages/tasks/          recurring agent tasks: tasks.json, when a task is due, what a task may do (pure; the run and the history are the app's)
packages/video-prompt-pack/
packages/windows/        the windowed desktop's pure layout model: windows, tabs, z-order, snapping, presets, saved form (no DOM)
mobile/                  the Android app's Capacitor project (docs/architecture/mobile.md): the committed Android project, the pure twins under src/ and their tests under test/
vendor/noto-sans-cjk/    @caotang/font-noto-cjk
vendor/noto-emoji/       @caotang/font-noto-emoji
vendor/noto-color-emoji/ @caotang/font-noto-color-emoji (the colour emoji, compiled offline to PDF operators)
vendor/noto-sans-arabic/ @caotang/font-noto-arabic
vendor/noto-sans-hebrew/ @caotang/font-noto-hebrew
site/                    the landing page; the workspace package `@caotang/site`, built from `site/` into `site/dist/` by `node tools/build-site.mjs`
e2e/                     Playwright specs; e2e/unit/ holds the pure model specs
test/                    repo-level vitest guards (lockfile, toolchain floor, guide claims, …)
tools/                   third-party-notices.mjs
docs/architecture/       one spec per module — the contract
docs/decisions.md        standing decisions, one line each, with who decided (new ones arrive as docs/decisions.d/ fragments)
changelog.d/             changelog fragments, folded into CHANGELOG.md at release (tools/fragments.mjs)
```

## Conventions

For product context and the incumbent design language, read [PRODUCT.md](PRODUCT.md) and [DESIGN.md](DESIGN.md); the linked architecture specs remain the source of truth.

These are the project's own rules (see `CONTRIBUTING.md` and `docs/decisions.md`); they hold everywhere.

- **The specs are the contract.** `docs/architecture/*.md` and the code agree. If the code does something the spec does not say, either the code is wrong or the spec is incomplete — fix one of them **in the same pull request**. Changing behaviour a spec describes means changing the spec deliberately in the same PR and adding a `docs/decisions.d/` fragment.
- **A new command, tool, project-format file or setting starts in its spec.**
- **Projects stay local.** Nothing is sent anywhere except the provider and MCP servers the writer configured.
- **Keys and tokens never go into a project, a bundle, an export or a log.**
- **The agent changes the project only through the command bus**, so every change is gated, logged and undoable.
- **Project files stay plain text.** A project is a folder: `caotang.json` (manifest), `coherence.json`, `docs/` (one file per scene, `.md` / `.fountain` / `.ink`), `codex/`, `assets/`, `exports/`, `sessions.jsonl`.
- **Commits:** the subject is a plain sentence saying what is now true (`The export dialog shows a refused compile beside Compile.`), not "Fix bug". One logical change per commit.
- **Pull requests:** one change, describable in a sentence or two; say what changed, why, and how you checked it; include tests (a unit test for module behaviour, an e2e test for anything a writer sees); update the writer-facing docs (`README.md`, `docs/USER-GUIDE.md`, and a `changelog.d/` fragment) when behaviour changes.
- **README.md is the project overview, not a changelog.** Per-change notes go to `CHANGELOG.md` and `docs/USER-GUIDE.md`, never to the top of `README.md`. The README changes only when a feature section, the privacy section, the licence or the developer quick start changes; detailed reference material lives in `docs/REFERENCE.md`.
- **User-facing text** is plain words, whole sentences, and names what the writer can do next.
- **Tests never need a real provider key.** They run against the built-in mock and demo providers.

## Do / Don't

**Do**

- Run `pnpm verify`, `pnpm build` and `pnpm test:e2e` before opening a PR. CI runs the whole gate (`pnpm verify`, bundle-size check, landing page, MCP pack) once on Node 24, and on both Node 22.19.0 and 24 the engine-strict install, typecheck, production build, CLI bundle and `pnpm test:node-floor`; Chromium E2E runs on Node 24 in parallel, and a separate workflow gates PRs in Firefox and WebKit. The Windows leg (`verify (Windows)`)
  runs on a push to main, on the nightly schedule and on demand, not on every pull request; the desktop release runs it before packaging.
- Use `pnpm` — the workspace uses `workspace:*` dependencies, which npm and yarn do not resolve the same way.
- Regenerate `THIRD-PARTY-NOTICES.md` when you add or upgrade a dependency.
- Add a `docs/decisions.d/<YYYY-MM-DD>-<slug>.md` fragment when you change a standing rule, and update the matching spec.
- Add changelog entries as `changelog.d/<issue>-<slug>.md` fragments (front matter `section: Added|Changed|Fixed|…`, then `- ` bullets). See `changelog.d/README.md`, `docs/decisions.d/README.md` and CONTRIBUTING.md, "Changelog and decision fragments".

**Don't**

- Don't append to `CHANGELOG.md` or `docs/decisions.md` in a PR — every open PR would conflict on them. Add a fragment; `node tools/fragments.mjs fold` merges them at release time.

- Don't add `onlyBuiltDependencies` to `pnpm-workspace.yaml` naming a package that is not installed (see the gotcha above).
- Don't hand-edit `apps/desktop/dist/` — it is build output.
- Don't write a test that needs a provider API key, and don't let one reach a real provider endpoint.
- Don't put a token, a key or a session secret into a project folder, an export or a log line.
- Don't let the agent write to the project outside the command bus.
- Don't push to `main` — open a pull request.

## Environment variables

| Variable | Effect |
|---|---|
| `CAOTANG_BASE` | Build for a sub-path, e.g. `CAOTANG_BASE=/app/ pnpm build`. Default: asset paths start at `/`. |
| `CAOTANG_E2E_PORT` | Dev-server port for the Playwright suite (default 5173). Setting it also stops the suite from reusing an existing server. |
| `CAOTANG_E2E_PREVIEW_PORT` | Production-preview port (default = dev port + 1000). |
| `CAOTANG_SKIP_WORKER_SUITES` | `1` leaves `packages/sync-server/test/quota.test.ts` out of `pnpm test`, because its own concurrency cases reach the five-second case deadline on GitHub's Windows runner even with the shared runtime booted once per file; the other six Worker suites share one runtime and run everywhere. Set by the Windows legs only, and each Windows step's name says why. |
| `CAOTANG_MCP_ALLOW_WRITES` | `true` allows the MCP server to write to the project folder. |
| `CAOTANG_MCP_ALLOW_DIRECT_WRITES` | `true` lets the MCP server write without an agent session; off by default. |
| `CAOTANG_MCP_TOKEN` | Bearer token for the MCP server over HTTP (at least 16 characters). |

## Deploy

`.github/workflows/pages.yml` publishes [caotang.app](https://caotang.app/): the landing page, built from `site/` into `site/dist`, at the origin root, and the app built with `CAOTANG_BASE=/app/` at `/app/`. CI runs `node tools/build-site.mjs` and `node tools/check-site-size.mjs` beside the app build, and the page ships no JavaScript (its CSP keeps `script-src 'none'`; `docs/architecture/landing.md` is its spec). The build must be served from the **root of its origin** unless `CAOTANG_BASE` is used, and over **HTTPS** (WebCrypto key sealing and folder access need a secure origin). The CSP travels in the built `index.html` as a `<meta>` tag; no `_headers` file ships in the tree. For hosts that can send headers (Netlify, Cloudflare Pages), the deployer creates one — `README.md` shows the file to write.
