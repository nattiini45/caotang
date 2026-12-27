# Contributing to Caotang

Thank you for helping. This page covers setting up, the checks a change must pass, and how changes are reviewed.

## Set up

You need:

- **Node.js** in a version the `engines` field of [package.json](package.json) allows: 22.19 or later in the 22 line, 24, or 26 and later. CI tests the 22.19.0 floor and Node 24; Node 26 is allowed but not covered.
- **pnpm** in the version the `packageManager` field pins. Run `corepack enable` once and the right pnpm is used automatically. On Node 22, first update Corepack to 0.34.3 (`npm install --global corepack@0.34.3`); Node 22.12's bundled Corepack 0.29.4 could not verify pnpm's current signing key.
- **A Chromium-based browser** to run the end-to-end tests locally and to try folder saves. Firefox and WebKit are optional locally; CI gates pull requests in all three engines and also runs Firefox/WebKit nightly.

Then:

```sh
git clone https://github.com/nattiini45/caotang.git
cd caotang
pnpm install
pnpm dev        # the app at http://127.0.0.1:5173
```

## Check your change

```sh
pnpm verify                             # lint, typecheck and the unit tests
pnpm build                              # the production build in apps/desktop/dist/
node tools/build-site.mjs               # the landing page, built from site/ into site/dist/
node tools/check-site-size.mjs          # the landing page's HTML, CSS and asset caps, and no JavaScript
pnpm exec playwright install chromium      # once, for the pull-request end-to-end tests
pnpm test:e2e                              # Chromium suite and a production-build smoke test, never the opt-in real-key round
pnpm exec playwright install firefox webkit # optional, for the nightly cross-browser suite
CAOTANG_E2E_BROWSERS=all pnpm exec playwright test --project=webkit
```

These checks must pass before a pull request is merged. CI runs the whole gate — `pnpm verify`, the bundle-size check, the landing page's build and size, the MCP pack — once, on Node 24, and runs on both Node 22.19.0 and 24 the frozen engine-strict install, the typecheck, the production build, the command-line bundle and the unit suites whose subject runs in Node itself (`pnpm run test:node-floor`: the command line, the SDK, the MCP server, the sync server, and the store's folder and filesystem layer). That leg proves the floor instead of repeating the whole gate on it, and it verifies the pinned pnpm tarball's SHA-512 before installing it directly, while Node 24 uses Corepack. Chromium E2E runs on Node 24 in parallel. A separate workflow runs Firefox and WebKit E2E on every pull request and nightly, four shards plus a Modern gate per browser, then merges their reports into one HTML report. Each leg uses two workers and logs named test progress alongside its blob report. The dev server the suite starts pre-bundles the workspace packages, so a page load asks for hundreds of modules fewer; a server of your own that a local run reuses serves them as source and is slower.

The Chromium suite runs in three 45-minute shard jobs, with the existing `e2e (chromium)` name kept by an always-running summary that requires every shard and their merged report to succeed. The separate `e2e (chromium, Modern gate)` check keeps its name and runs in parallel; `verify` requires both checks. Workers, retries and local defaults are unchanged. Chromium blob reports use their own artifact prefix, so the Firefox/WebKit report merge remains separate.

Modern-shell cases use the shared `test` from `e2e/test.ts` and an explicit `@modern` tag. Mixed-shell cases derive that tag from their shell variant, never from their title. Only WebKit cases with that tag and the default 30-second budget receive 60 seconds; Classic, other engines and existing larger budgets keep their deadlines. Cases already using `test.slow` keep their existing policy without the tag. The extra headroom covers software-rendered wallpaper cost on CI; #698 tracks the separate product-performance investigation.

`tools/ci/shard-plan.mjs` assigns whole spec files by descending measured worker-seconds, always putting the next file on the lighter shard, and its three callers differ only in their inventory and their shard count. `tools/ci/chromium-shards.mjs` covers Chromium in three shards with `tools/ci/chromium-durations.json`; `tools/ci/firefox-shards.mjs` covers Firefox in four with `tools/ci/firefox-durations.json`; `tools/ci/webkit-shards.mjs` covers WebKit in four with `tools/ci/webkit-durations.json`, over the specs the `webkit` project runs (`playwright.config.ts`'s `chromiumOnlySpecs` leaves the rest to Chromium). Each durations file records the source run and every spec's summed successful case durations, including every project that runs that file. This balances browser work rather than case counts; the many fast `e2e/unit` cases do not displace half the browser scenarios. New files are included automatically using the measured median for their browser/model category. `node tools/ci/webkit-shards.mjs --plan` (or the Chromium or Firefox one) shows the complete assignment without starting a browser, and each tool refuses a plan that does not assign every spec exactly once — the leg then falls back to Playwright's own `--shard` and says so in its log, so a tooling fault cannot fail a suite whose tests are fine. Firefox splits the same way rather than by test count, which is what `--shard` does. Refresh a durations file from a completed zero-retry log of that browser when the workload changes substantially; the numbers are worker-time weights, not promised wall-clock durations, because a spec's own cost moves by 10–20 % between runs.

CI on a pull request from a fork runs with a read-only token (`permissions: contents: read`), so a workflow run cannot change the repository. If this is your first contribution, a maintainer approves your pull request's first CI run before it starts; this is a repository setting, and it only means the checks wait a little.

Tests run against the built-in mock and demo providers. They never need a real provider key, and no test may require one. The real-key provider round (`e2e/provider-smoke.spec.ts`) is separate and opt-in: it runs only with `CAOTANG_SMOKE=1`, which adds the `smoke` Playwright project, and a plain `pnpm test:e2e` lists none of it. Without that gate the spec reads no key and never opens the gitignored `caotang.env`, so a key file on your machine cannot make `pnpm test:e2e` spend. In CI it runs only when a maintainer dispatches the `provider-smoke` workflow from `main`, never on a pull request. To run the end-to-end suite beside another copy of Caotang, set `CAOTANG_E2E_PORT` (see docs/REFERENCE.md).

**README.md is the project overview, not a changelog.** Per-change notes go to `CHANGELOG.md` and `docs/USER-GUIDE.md`, never to the top of `README.md`. The README changes only when a feature section, the privacy section, the licence or the developer quick start changes; detailed reference material lives in `docs/REFERENCE.md`.

If your change adds or upgrades a dependency, regenerate the licence notices with `node tools/third-party-notices.mjs --write`; a test fails when they no longer match the lockfile.

### Bundle size

After `pnpm build`, run `node tools/check-bundle-size.mjs`. It prints every JS chunk (raw and gzip) and fails when a chunk is over 500 kB and not on its allow-list, when an allow-listed chunk is over its own cap (fontkit, one library that loads only for CJK and emoji text in a PDF, may reach 750 kB), when the first load (the entry and what `index.html` preloads with it) is over its gzip budget, or when all JS is over its ceiling. CI runs it right after the build. Vite's own 500 kB warning is turned down to the highest cap, so this script is the gate.

The numbers are in one object, `BUDGET`, at the top of `tools/check-bundle-size.mjs`. A heavy library that only some writers use (the MCP SDK, the Ink compiler, docx, fontkit) is loaded where it is used, not in the first paint. Code that compiles Ink needs the compiler loaded first: a Node entry awaits `loadInkCompiler()` before it opens a project, the vitest setup file (`test/setup-ink-compiler.ts`) does it for tests, and `compileInk` throws `InkCompilerNotLoaded` until it has. If your change makes the build grow past a number, load the new code on use if you can. Check deduplication, dead code and lighter dependencies too. When the remaining growth is required, raise the number in the same change: build, run the script, put the measured size plus about 1% in `BUDGET`, pin it in the bundle tests, and record the measurement and optimisations in a `docs/decisions.d/` fragment. An allow-list entry is debt, and the script fails once its chunk is back under 500 kB, so remove the entry then.

### The landing page

`site` is a workspace package (`@caotang/site`): the landing page at caotang.app, built from `site/` into `site/dist`. React is a build-time dependency only, and the page ships no JavaScript. Build it with `node tools/build-site.mjs`, which fails when the page would carry a script, an inline style or an event handler, then gate it with `node tools/check-site-size.mjs`, which fails on any JavaScript file and on HTML, CSS or asset bytes over the caps in its `BUDGET` (112,000 B HTML, 69,000 B CSS and 31,400 B assets raw; JavaScript is 0 B). CI runs both beside the app build on every pull request. The spec is [docs/architecture/landing.md](docs/architecture/landing.md), and [site/REHEARSAL.md](site/REHEARSAL.md) records how each picture was checked.

### Translation guards

`pnpm verify` runs three repository guards, and each has a deliberately failing fixture under `test/fixtures/i18n-guards/`:

- `tools/check-ui-strings.mjs` counts unwrapped user-facing strings in `apps/desktop/src` against `tools/ui-strings-baseline.json`. A new file starts at zero; a rename leaves a stale entry plus a zero-allowance path. When a file's count goes down, lower the baseline with `node tools/check-ui-strings.mjs --write` and commit it. Do not convert by adding an allowance for a new path.
- `tools/check-translations.mjs` runs `lingui extract` and compares the result, compiles every message, checks placeholder parity and translator hygiene. The picker's completion figures are derived from the committed `.po` catalogues at dev, build and test time (`tools/i18n-stats.mjs`), so there is no generated statistics file to update. Extraction rewrites `POT-Creation-Date`; the guard normalises that one header. Missing translations do not fail.
- `tools/logical-css.mjs` fails on a physical direction declaration outside `tools/logical-css-allowlist.json`. The allowlist is per declaration context, never per file: a new physical rule needs an explicit allowlist edit in the same PR if it is genuinely physical (the editor's ruler, a page preview, a scrubber), and `--write` only lowers entries.

See [i18n.md §8.2](docs/architecture/i18n.md#82-ci-checks-all-in-pnpm-verify) for the contract.

To add or improve an interface language, follow [TRANSLATING.md](TRANSLATING.md); `node tools/translation-report.mjs` prints completion and credits.

### PDF validation

CI's `pdf-validate` job checks both PDFs the app writes with tools other than the ones that wrote them. To run it yourself after changing a PDF writer:

```sh
CAOTANG_PDF_OUT=/tmp/pdfs pnpm exec vitest run packages/exporter/test/pdf-write-corpus.test.ts   # writes the corpus and expected.json
node tools/pdf-validate/check.mjs /tmp/pdfs                                                       # structure, fonts and pdf.js
node tools/pdf-validate/check.mjs /tmp/pdfs --external                                            # also qpdf, Poppler, Ghostscript, MuPDF and veraPDF
```

The corpus test writes nothing without `CAOTANG_PDF_OUT`, so `pnpm verify` is unchanged. The external tools are CI-only (`apt-get install qpdf poppler-utils ghostscript mupdf-tools`, and veraPDF from its own release) and never ship; a tool that is not installed fails the run, and `--external=pdftotext,qpdf` runs just those named. veraPDF needs a Java runtime: CI installs the pinned release with `bash tools/ci/verapdf-install.sh <version> <sha256> <dir>` and puts that directory on `PATH`. None of this is a check in Acrobat or on paper: the validators in CI are the check.

### XLSX interop

CI's `office-interop` job opens the `.xlsx` files the app writes in openpyxl and in LibreOffice. To run it yourself after changing `render-xlsx.ts` or one of the tables it writes:

```sh
CAOTANG_XLSX_OUT=/tmp/xlsx pnpm exec vitest run packages/exporter/test/xlsx-write-corpus.test.ts   # writes the corpus and expected.json
python3 tools/office-interop/check_xlsx.py /tmp/xlsx --skip-libreoffice                             # package parts and openpyxl
python3 tools/office-interop/check_xlsx.py /tmp/xlsx                                                # also LibreOffice (soffice on PATH)
python3 tools/office-interop/xlsx_negative_controls.py /tmp/xlsx                                    # three broken copies the checker must reject
```

The corpus test writes nothing without `CAOTANG_XLSX_OUT`, so `pnpm verify` is unchanged. The checker needs `pip install openpyxl==3.1.5`, and LibreOffice is CI-only (`apt-get install libreoffice-calc`); a missing `soffice` fails the run unless you pass `--skip-libreoffice`. The job also runs the negative controls, so a checker that has stopped failing cannot pass. Excel and Numbers cannot run in CI: the by-hand list and its results table are in [docs/testing/office-interop.md](docs/testing/office-interop.md).

## Prompts and evals

Every text Caotang sends a model that is not the writer's own is pinned, so a change to it is a change you review. Two goldens hold them, and both are rewritten on purpose with `CAOTANG_UPDATE_GOLDEN=1`:

- **The prompt manifest** (`packages/harness/test/golden/prompt-manifest.json` and `.md`) holds the hash and the full text of the planner prompts, the draft roles, the review prompts and every tool description. If you reword a tool's description and its meaning changes, bump its `descriptionVersion` in the same change; the test fails naming the tool when the text changes and the version does not, and the rewrite refuses until you bump it.
- **The golden tasks** (`packages/harness/test/golden-tasks/`) replay a cassette per task through the mock gateway, with no key and no network. A prompt, a tool description or a context change that alters a request fails the replay with the message and character that changed. If the change is meant, record again (`CAOTANG_UPDATE_GOLDEN=1 corepack pnpm vitest run packages/harness/test/golden-tasks`), read the cassette diff the way you read a golden, and say in the pull request why the requests moved. A re-record is reviewed like a golden change, never waved through.

The cassettes in the repository are synthetic: a person wrote the model's answers, and their header says so. Do not describe them as evidence about any model. To record a real model locally, set its `CAOTANG_SMOKE_<PRESET>` key and run `pnpm eval:record --task <id|all> --preset <id>` (or `--model <preset:model>`). To compare models locally, run `pnpm eval:bench --models <preset:model[,…]> [--repeat 3]`; `--judge <preset:model>` adds voice and clarity scores in their own column and never changes pass/fail. Both commands refuse in CI, spend your own keys, and never run as part of `pnpm verify` or `pnpm test`.

A pull request that adds or changes a cassette checks that: the header names the task and says `synthetic` when a person wrote the answers; no key, token or manuscript text that is not a fixture is in it; the task's checks fail when the answer is made worse (the test file shows one); and the diff of the cassette matches the prompt change it is there for.

## The specs are the contract

Each module is specified in [docs/architecture/](docs/architecture/), and the code and the spec agree:

- If the code does something the spec does not say, either the code is wrong or the spec is incomplete. Fix one of them in the same pull request.
- To change behaviour that a spec describes, change the spec deliberately, in the same pull request, and record the rule and why in [docs/decisions.md](docs/decisions.md): a new line goes in a fragment file under `docs/decisions.d/` (see [Changelog and decision fragments](#changelog-and-decision-fragments)); changing an existing line edits the log itself.
- A new command, tool, file in the project format, or setting starts in its spec.

Some rules hold everywhere, and a change that breaks one needs a strong case:

- Projects stay local, and nothing is sent anywhere except to the provider and MCP servers the writer configured.
- Keys and tokens never go into a project, a bundle, an export or a log.
- The agent changes the project only through the command bus, so every change is gated, logged and undoable.
- Project files stay plain text.

## Commits

Write each commit subject as a plain sentence that says what is now true, for example:

```
The export dialog shows a refused compile beside Compile.
```

Not "Fix bug" or "Update exporter". Use the body for the reason, when the subject does not make it obvious. One logical change per commit.

## Issues

Open an issue from one of the forms: Bug report, Feature request, Documentation or Tech debt. Blank issues are turned off. Each form sets the issue's type label, and asks which areas the issue touches; that answer is required, and you can pick more than one.

GitHub cannot make a label required, so `.github/workflows/issue-labels.yml` does the rest. When an issue is opened, edited or reopened, it adds the `area:*` label for each area you picked. An open issue that still has no type label (`bug`, `enhancement`, `tech-debt`, `documentation`, `roadmap`, `known-limit` or `accessibility`) or no `area:*` label gets `needs-triage`, and loses it as soon as it has both. The workflow only adds area labels and never comments; a maintainer can add or remove any label by hand. To add an area, create the `area:*` label and add it to the Area options of every form (`test/issue-labels.test.ts` checks the forms agree).

## Pull requests

- Keep a pull request to one change you can describe in a sentence or two.
- Say what changed, why, and how you checked it. Link the issue if there is one.
- Include tests: a unit test for module behaviour, an end-to-end test for anything a writer sees.
- Update the docs a writer reads ([README.md](README.md), [docs/USER-GUIDE.md](docs/USER-GUIDE.md), and the changelog through a `changelog.d/` fragment) when behaviour changes. Tests check that the guide lists no built feature as missing.
- Never append to `CHANGELOG.md` or `docs/decisions.md` directly; add a fragment (below).

## Changelog and decision fragments

Every pull request used to append to `CHANGELOG.md` and `docs/decisions.md`, so each merge put every other open pull request into conflict. A new entry is now a file of its own, and two pull requests never touch the same lines:

- A changelog entry is `changelog.d/<issue-number>-<short-slug>.md`, with front matter `section: Added` (or Changed, Deprecated, Removed, Fixed, Security, Known limits) and then the `- ` bullets as they should read under `## Unreleased`.
- A decision is `docs/decisions.d/<YYYY-MM-DD>-<short-slug>.md`, with an optional front-matter `section:` naming a `## ` heading of `docs/decisions.md` (the end of the file otherwise), then the `- ` bullets with their usual `[delegated <date>]` or `[owner]` tag.

[changelog.d/README.md](changelog.d/README.md) and [docs/decisions.d/README.md](docs/decisions.d/README.md) show a complete fragment. `pnpm verify` checks every fragment (`test/fragments.test.ts`); `node tools/fragments.mjs check` does the same alone. Fragments only add: correcting or removing an entry already in a log still edits the log. A repository test that looks for a line in either log reads it with `readFolded` from `tools/fragments.mjs`, so it sees fragments as well.
- Write user-facing text in plain words, in whole sentences, and name what the writer can do next.
- Every pull request is reviewed before it is merged. Expect questions, and expect to be asked to split a large change.

For a large change, open an issue first so the design can be agreed before you build it.

## Releasing

Only maintainers release. A release is a tag; a workflow builds everything else.

1. Set the same version in `packages/mcp-server/package.json`, `packages/mcp-server/manifest.json` and `server.json` (including the version in its `identifier` URL), run `node tools/fragments.mjs fold` (it writes every fragment into `CHANGELOG.md` and `docs/decisions.md` and deletes the fragment files), then rename `## Unreleased` in `CHANGELOG.md` to that version and start a new empty `## Unreleased` above it. The release notes are that section, and the tag check refuses while `changelog.d/` still holds a fragment. A `desktop-v<version>` tag takes its notes the same way, so fold before that tag too.
2. Tag the commit `v<version>` and push the tag. `.github/workflows/release.yml` stops unless the tag matches those three versions, then runs `pnpm verify`, packs the bundle, builds the command line and creates the release with `caotang-mcp-<version>.mcpb`, `caotang.mjs` and `SHA256SUMS`. The continuity-scan workflow template (`docs/ci/continuity-scan.yml`) pins `caotang.mjs` by the hash in `SHA256SUMS`.
3. Nothing to do: the same workflow lists the release in the MCP Registry once the release exists, in its `registry` job, which signs in with GitHub OIDC (no password, token or secret) and runs a pinned `mcp-publisher`. The job takes the hash of the `.mcpb` from the release's `SHA256SUMS` and writes it into `fileSha256` in its own copy of `server.json`; the committed file is not changed. The committed `fileSha256` may be the zero placeholder, or it must equal the release's hash; the job stops when it holds any other hash, because then `server.json` and the release disagree. The registry does not check the hash; clients do, before they install.

To list an existing release in the registry without releasing again (for example `v0.1.0`, or a release whose `registry` job failed), run the `release` workflow by hand from the main branch (**Actions > release > Run workflow**, or `gh workflow run release.yml --ref main -f tag=v0.1.0`). Only the `registry` job runs; the release job is skipped. The registry refuses a version that is already listed, so the run fails for a release it already has.

The bundle is not signed.

## Security

Do not report vulnerabilities in public issues. See [SECURITY.md](SECURITY.md).

## Licence

Caotang is released under the [MIT License](LICENSE). By contributing, you agree that your contribution is licensed under the same terms, and you confirm that you have the right to contribute it.
