# Caotang reference

The detailed reference for building, self-hosting and testing Caotang, the project folder format, the MCP server, the command line and continuity checks in CI. The [README](../README.md) is the overview.

## Install and run

From the repository root, after you clone it:

```sh
pnpm install
pnpm dev
```

`pnpm dev` serves the app at http://127.0.0.1:5173.

For a production build, run `pnpm build`, then `pnpm --filter @caotang/desktop preview`. The build goes to `apps/desktop/dist/`, with `THIRD-PARTY-NOTICES.md` inside it. A custom Vite `--outDir` carries the same production notices in that directory. The preview serves it at http://127.0.0.1:4173 by default. Two things to know about it:

- The build works at the root of its origin, so serve it from the root, as the preview does, unless you built it for a sub-path with `CAOTANG_BASE` (see Self-hosting).
- Projects are kept per origin, which is the address and the port together. A project you made at http://127.0.0.1:5173 does not appear at http://127.0.0.1:4173. Export a bundle to move one.

## Self-hosting

Caotang is static files, so any static host can serve it: GitHub Pages, Netlify, Cloudflare Pages, an S3 bucket, or nginx on your own machine. There is no server part to run.

1. Build it: `pnpm install`, then `pnpm build`. The site is everything in `apps/desktop/dist/`, with `THIRD-PARTY-NOTICES.md` beside it. Copy the whole folder.
2. **Serve it over HTTPS.** Browsers offer the WebCrypto key sealing and the folder access Caotang uses on secure origins only (`https://`, or `http://localhost` and `http://127.0.0.1` on your own machine).
3. **Serve it at the root of its origin** (`https://writing.example.com/`), or build it for a sub-path with `CAOTANG_BASE`: `CAOTANG_BASE=/caotang/ pnpm build` makes a build that works at `https://example.com/caotang/`. By default the build's asset paths start at `/`.
4. **Folder saves need a Chromium browser** (Chrome, Edge, Brave, Arc and the like), which have the File System Access API. In other browsers, projects live in the browser and move as `.caotang` bundles.

Projects are kept per origin: a project made on one host does not appear on another. Export a bundle to move one.

The static build does not open an account project on its own. An embedding shell can hand the studio an encrypted project to edit or open its separate read-only reader. The account editor’s save status tells you what reached the account and what is still on this device. See [the hosted project receiver](architecture/hosted.md#27-receiving-a-hosted-project) for what the shell must supply.

The build's `index.html` already carries its Content-Security-Policy in a `<meta>` tag. A host that can send headers can send the same policy as a header, and add the protections a `<meta>` tag cannot (`frame-ancestors`):

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src *; worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
```

`connect-src *` is deliberate: the agent talks to whichever provider and MCP servers you configure, straight from your browser. If you tighten it, list the providers you use, and `http://127.0.0.1:*` if you use a local model preset (Ollama, LM Studio, llama.cpp).

For **Netlify** or **Cloudflare Pages**, put the headers in a `_headers` file in `apps/desktop/dist/` (or in `apps/desktop/public/`, so each build copies it):

```
/*
  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src *; worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
```

For **nginx**:

```nginx
server {
    listen 443 ssl;
    server_name writing.example.com;
    root /var/www/caotang;   # the contents of apps/desktop/dist

    add_header Content-Security-Policy "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; connect-src *; worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'; frame-ancestors 'none'" always;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;

    location / {
        try_files $uri /index.html;
    }
}
```

The repository's [Pages workflow](../.github/workflows/pages.yml) deploys caotang.app: the landing page built from [`site/`](../site/) into `site/dist`, at the root, with `llms.txt`, `robots.txt` and a sitemap, and the same build, made with `CAOTANG_BASE=/app/`, at `/app/`. `site` is a workspace package (`@caotang/site`), and React is its build-time dependency only: the page ships no JavaScript. CI runs `node tools/build-site.mjs` and `node tools/check-site-size.mjs` beside the app build, and [docs/architecture/landing.md](architecture/landing.md) is the spec.

The standalone [`@caotang/sync-server`](../packages/sync-server) package is a self-hostable authentication and live-push skeleton, not a server that the browser app uses. It provides GitHub OAuth and per-identity WebSocket connectivity against deployment-supplied bindings. Optional presence counts other live browser profiles, deduplicates their tabs and announces joins, departures and explicit activity without disclosing profile identifiers. A profile is not a physical-device fingerprint. It stores no projects, adds no account to the local app, and is not a complete sync service. See its [contract and required bindings](architecture/sync-server.md). Its local runtime tests mock GitHub and require no credentials: `pnpm exec vitest run packages/sync-server/test`.

## Test

```sh
pnpm verify                             # lint, typecheck, and the unit tests in packages/ and test/
pnpm exec playwright install chromium   # once, for the browser the pull-request end-to-end tests use
pnpm test:e2e                           # the Chromium Playwright suite
pnpm exec playwright install firefox webkit  # once, for the optional cross-browser suite
CAOTANG_E2E_BROWSERS=all pnpm exec playwright test --project=webkit  # run a cross-browser project
```

The agent's golden writing tasks run inside `pnpm verify`: each replays a committed cassette through the mock provider, with no key and no network, and fails when a prompt or tool description would send a model something different from what was recorded. The cassettes are synthetic (hand-written answers), so they guard the prompts and the harness and say nothing about any model. Recording from real models and a model benchmark are not available yet.

`pnpm verify` does not run the desktop's pure model specs in `e2e/unit`, because they are Playwright specs. `pnpm test:e2e` runs them, with the dev-server suite and a smoke test of the production build (`e2e/prod-smoke.spec.ts`), which uses `vite preview` on its own port.

The end-to-end suite starts its own dev server, or, outside CI and when `CAOTANG_E2E_PORT` is not set, reuses one already on port 5173. To run it beside another copy of Caotang, give each checkout its own port with `CAOTANG_E2E_PORT`, for example `CAOTANG_E2E_PORT=5183 pnpm test:e2e`. In PowerShell, set it first with `$env:CAOTANG_E2E_PORT = 5183`. The production preview then uses that port plus 1000, or `CAOTANG_E2E_PREVIEW_PORT` when you set it.

Continuous integration (`.github/workflows/ci.yml`) runs a `verify` matrix on Node 22.19.0 and 24. Each leg uses a frozen, engine-strict install, then runs `pnpm verify`, `pnpm build`, the bundle-size check, the MCP server pack and the CLI bundle build. Node 22.19 CI installs the pnpm tarball directly after checking its SHA-512 against the `packageManager` pin; Node 24 uses Corepack. The Node 24 Chromium E2E suite runs as an independent job in parallel, alongside `office-interop` (the `.xlsx` corpus in openpyxl and LibreOffice) and `pdf-validate` (pdf.js, qpdf, Poppler, Ghostscript, MuPDF and veraPDF). A separate workflow gates pull requests in Firefox and WebKit, also runs nightly and on demand, with four Firefox shards, three WebKit shards and a Modern gate per browser. Each leg uses two workers and logs named test progress alongside its blob report; results merge into one HTML report uploaded when a shard fails. Set `CAOTANG_E2E_BROWSERS=all` locally to enable those projects. Folder-access specs skip outside Chromium, and `e2e/non-chromium-storage.spec.ts` checks the bundle-only path those browsers use.

A real-key check of the provider presets, `e2e/provider-smoke.spec.ts`, runs only with `CAOTANG_SMOKE=1` and `CAOTANG_SMOKE_<PRESET>` keys set, on your machine or by a maintainer's manual dispatch of the `provider-smoke` workflow (`gh workflow run provider-smoke.yml -f presets="anthropic deepseek"`); it never runs on a pull request. Without that gate a plain `pnpm test:e2e` lists none of it and the spec opens no key file, so a `caotang.env` on your machine cannot make the suite spend. See [providers-browser-cors.md](architecture/providers-browser-cors.md#3-the-real-key-round).

The scripted demo is [`e2e/demo.spec.ts`](../e2e/demo.spec.ts). It builds a three-chapter story, has the agent draft a scene and approve the draft, reorders the story on the corkboard, and compiles it to Word. Then it unzips the file and checks its structure. The demo runs on the built-in demo provider, with no key.

In Modern, **Import…**, **Filters**, the Codex's **Filter** and **More** disclosures close on an outside click or Escape; Escape returns focus to their heading. Classic's always-visible controls stay visible.

An open native filter picker keeps its first Escape before **Filters** closes.

On phones, Home shows existing projects first visually and Settings' sections scroll sideways on one row, in either interface. Soft scroll edges show where more dialog, sidebar or Settings content remains; reduced transparency, higher contrast and forced colors keep native scrolling without the fades. Modern's sidebar tabs wrap when translated labels need more room instead of cutting off their names. Home's screen-reader and keyboard order are unchanged (#496). Confirm and Choice dialogs consistently put Cancel before their actions.

## Your key and your privacy

Usage accounting is stored in this browser, including day and turn detail across reloads. It records token counts and costs at each call's prices, not prompts or replies, and clearing the app's browser data removes it. It is separate from the project's files and the in-memory agent Trace.

The agent shows the cost of each turn at its recorded call prices and a total for the current conversation across visits, with a profile/model/role breakdown. Forked history keeps its original accounting and is not charged again. Settings › Providers shows daily costs, estimated and unpriced counts, optional cache/reasoning detail and a local usage CSV export. A partial total is labelled; your provider's bill remains authoritative.

- **Bring your own key.** Add a provider in **Settings › Providers**: pick a preset (its address and authentication are filled in) or a generic endpoint of your own, choose a model, and paste the key. When you save, Caotang lists the provider's models to check it works.
- **Your key stays in this browser.** It is sealed with a key the page cannot export, and it is never written into a project file. Sealing keeps a stored key from being read out of storage. It does not protect against code running in the page while Caotang is open.
- **Requests go to the provider you chose.** The agent sends requests only to the endpoint of the profile each task role resolves to. A local model preset (Ollama, LM Studio, llama.cpp) talks to a server on your own computer, over plain http at a loopback address only, so the text stays on the machine; every other provider needs https. The built-in demo provider makes no network request at all.
- **Your text goes to that provider when the agent works.** The parts of the project the agent needs are sent with each request. The agent panel shows what it left out. A model review on the Findings tab sends the text it reads, after you approve its plan.
- **MCP servers are off until you turn them on.** **Settings › MCP & tools** is off by default, and while it is off no server is contacted. Once you turn it on and connect a server, Caotang sends requests to that server's address (https, or http on your own computer): to list its tools, and to check a tool before the agent calls it. When the agent calls a tool, the arguments it chose for that call go to that server, and the result comes back to Caotang. Caotang does not contact a server you have not connected.
- **No account, no Caotang server, no analytics.** Projects live in your browser. Export a bundle to keep a copy you can open anywhere.

## Projects on disk

A project is a folder:

```
caotang.json          the manifest: the binder tree, the codex, the vocabulary, recipes, filters and goals
caotang.json.bak.1..3 the three previous manifests
coherence.json        the findings and check runs, beside the manifest
tasks.json            the recurring agent tasks, definitions only (when each last ran stays in the browser)
docs/                 one file per scene, note or dialogue container, named by id: .md, .fountain or .ink
codex/                one file per codex entry
assets/               images: storyboard pictures and the cover
exports/              compiled files
sessions.jsonl        writing sessions, appended to and read back when the folder opens
.caotang-mcp.lock     present while an MCP server is running on the folder
```

The full format is in [docs/architecture/project-format.md](architecture/project-format.md). A bundle is the same folder, zipped.

## Caotang as an MCP server

Caotang can serve a project folder to an outside AI tool over the Model Context Protocol. The full reference is [packages/mcp-server/README.md](../packages/mcp-server/README.md).

Build the server once:

```sh
pnpm --filter @caotang/mcp-server build
```

This writes `packages/mcp-server/dist/caotang-mcp.mjs`, one file that runs with `node` (22 or later). To make an MCP bundle that a host can install, run:

```sh
pnpm --filter @caotang/mcp-server run pack
```

This writes `packages/mcp-server/dist/caotang-mcp-0.1.0.mcpb`. Or download `caotang-mcp-<version>.mcpb` from the [latest release](https://github.com/nattiini45/caotang/releases/latest), where `SHA256SUMS` holds its SHA-256. The bundle has the server, its manifest, the notices and the license. The manifest is checked by the MCPB CLI that this package pins. The host asks for a project folder and an **Allow changes** setting, which is off by default. The bundle is not signed, and it has not been run in a real MCPB host; it has been checked and run over stdio.

Serve a project folder over HTTP, on `127.0.0.1` only:

```sh
node packages/mcp-server/dist/caotang-mcp.mjs serve --project ~/Writing/my-novel
```

The server is read-only unless you add `--allow-writes`, or set `CAOTANG_MCP_ALLOW_WRITES=true`. Writes then stage in agent sessions by default; `--direct-writes` is the explicit opt-in that lets a write run without one. Reading the story timeline never writes, in either mode: the `timeline.read` tool, the `caotang://timeline` resource (the model as JSON, with the parts, zones and unscheduled scenes) and the `caotang://timeline.csv` resource (the rows of the `timeline-csv` export). With writes allowed, fourteen tools apply their change at once (`meta.set`, `notes.append`, `synopsis.set`, `continuity.apply`, `coherence.apply`, `filter.save`, `goal.save`, `coherence.setFindingStatus`, `shots.annotate`, `pictures.annotate`, `pictures.attach`, `comic.letter`, `session.open` and `session.discard`), and seventeen ask you to confirm each call in the host before anything is written (`binder.restructure`, `codex.write`, `codex.import`, `doc.import`, `export.compile`, `notes.replace`, `vocabulary.upsert`, `pictures.place`, `timeline.edit`, `comic.derive`, `comic.scriptFromPages`, `scene.apply`, `synopsis.apply`, `shots.apply`, `prompt.apply`, `dialogue.apply` and `session.commit`). A timeline edit answers with what the folder holds after both of its files are read back; when only one of them could be saved it says so plainly. Add `--create "New Book"` to make a new project in a folder that does not have one yet. `--create` is refused for a folder that already holds document or codex files, or manifest copies (`caotang.json.*`), so it cannot take them over.

**Token.** Over HTTP the server prints a bearer token once, when it starts. To choose the token yourself, set `CAOTANG_MCP_TOKEN` to at least 16 characters before you start the server. Every request must send `Authorization: Bearer <token>`.

**Stdio.** To let a host start the server itself, add `--stdio`. The host's process boundary takes the place of the port and the token:

```sh
node packages/mcp-server/dist/caotang-mcp.mjs serve --project ~/Writing/my-novel --stdio
```

**Connect a host.** Over HTTP, the endpoint is `http://127.0.0.1:7433/mcp`. The port is 7433 unless you pass `--port`. A host that takes an `mcpServers` entry needs this:

```json
{
  "mcpServers": {
    "caotang": {
      "type": "http",
      "url": "http://127.0.0.1:7433/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Besides the tools, the server offers the project's text as **resources**, which you attach on purpose (in Claude Code, `@caotang:caotang://doc/…`; in Cursor, the resource picker), and five **prompts** that hand your host's model the context Caotang builds for a job: `draft-scene`, `fill-synopsis`, `continuity-check`, `codex-from-doc` and `revise-with-codex`. A resource carries a whole document, and one over 2 MiB is refused, never cut. The prompts run on your host's model, so the text they carry goes to that model, as it does when the host reads a document through a tool; Caotang calls no model and holds no key. See the server's README, Resources and Prompts.

Three things to know before you connect:

- A change that needs confirmation is refused, with nothing written, if the host cannot show a confirmation. The host must support MCP elicitation.
- A host on a 2025 protocol revision confirms changes over HTTP when it declares elicitation and keeps the `Mcp-Session-Id` the server returns when it starts the session. The server holds at most 16 such connections, closes one that has been idle for 30 minutes, and answers `503` to a new host while all 16 are busy. A host that cannot keep a session can connect over `--stdio`, or install the `.mcpb` bundle, which runs over stdio.
- While the server runs with `--allow-writes`, save its folder from the Caotang app only with the server stopped, or with each save question checked. The app asks before it saves over the server's lock, but a confirmed save can still overwrite what the server wrote (see the server's README, Known gaps).

The tools that need a model, `scene.draft`, `synopsis.fill`, `continuity.scan`, `coherence.review`, `shots.derive`, `prompt.draft`, `prompt.variant` and `dialogue.draft`, are not available over MCP, because the server holds no provider key. For scenes, synopses, shots, video prompts, continuity findings, coherence reviews and dialogue the host's own model writes instead: `scene.brief`, `synopsis.brief`, `shots.brief`, `prompt.brief`, `continuity.brief`, `coherence.brief` and `dialogue.brief` hand it what Caotang's agent would send, and `scene.apply`, `synopsis.apply`, `shots.apply`, `prompt.apply` and `dialogue.apply` put its reply in the project after you confirm, except `continuity.apply` and `coherence.apply`, which verify their findings and record them in `coherence.json` without changing manuscript or codex text; coherence applies run in two rounds because verification depends on extraction. For a shot that already has a prompt, `prompt.brief` can ask for camera, lighting, style or audio variations; `prompt.apply` writes only the exact alternative named in `pick`. The confirmation is not a review, so read what the model wrote first; undo restores a scene, synopsis, storyboard, prompt or dialogue change, while continuity and coherence findings are managed in the findings inbox. [Drafting with the host's model](../packages/mcp-server/README.md#drafting-with-the-hosts-model) has the details. [Bringing existing writing into Caotang](USER-GUIDE.md#bringing-existing-writing-in-through-the-mcp-server) explains the import tools, `doc.import` and `codex.import`, which are available. With writes allowed, `export.compile` compiles the manuscript, one item or a saved recipe in any export format, EPUB included, once the host confirms it.

### Install the bundle

1. Build `caotang-mcp-0.1.0.mcpb` with the `pack` command above, or download it from the latest release.
2. Drag the file onto an MCPB host such as Claude Desktop, or open it with the host. The host shows a dialog with the bundle's name, its description and two settings.
3. Under **Project folder**, choose a folder that already holds a Caotang project.
4. Leave **Allow changes** off unless you want the assistant to change the project. Off, the assistant can only read it. On, some changes still ask you to confirm them in the host first.
5. The host may warn that the bundle is not signed and offer **Install Anyway**. The warning means the host cannot name a publisher for the file, because the signing tool today produces bundles that hosts refuse. The code is open, and you can build the same file from source with the `pack` command. Install it only if you built it or took it from this project's release.

The server runs on your computer over stdio and opens no network port. Uninstalling the bundle removes the server and leaves your project folder as it was. The wording of the dialog differs between hosts and versions.

The bundle is not signed, and it has not been tested in a real host yet. [packages/mcp-server/HOST-CHECKS.md](../packages/mcp-server/HOST-CHECKS.md) lists the checks and holds the results; it has none so far. The release lists the file's SHA-256 in `SHA256SUMS`.

## Caotang from the command line

Node scripts can use [`@caotang/sdk`](../packages/sdk/README.md) to read a turn's events and report separately. Concurrent event reads are delivered in request order, and outstanding reads settle when the iterator ends, fails or is returned.

`caotang agent` runs one turn of the agent on a project folder and exits, for a terminal, a Makefile, a cron job or CI. It is read-only unless you say otherwise: without `--write` nothing in the folder changes, and the files that would change are printed as a diff. Build it with `pnpm --filter @caotang/cli build`, which writes `packages/cli/dist/caotang.mjs` (one file; run it with `node`, and keep its `fonts/` folder beside it).

```sh
# The demo provider: no key, no network. Prints the reply, exits 0, writes nothing.
node dist/caotang.mjs agent -p "Check the manuscript for continuity problems." --mock --project ~/Writing/my-novel

# A review with your own key, read-only. The key comes from the environment, never from a flag.
CAOTANG_API_KEY=... node dist/caotang.mjs agent -p "Check the manuscript for continuity problems." \
  --provider openrouter --project ~/Writing/my-novel --output-format json

# Approve every card the plan shows, save the folder, and print what changed.
CAOTANG_API_KEY=... node dist/caotang.mjs agent -p "Fill in the synopses for Chapter 1." \
  --provider openrouter --project ~/Writing/my-novel --permission approve-all --write
```

| Flag | Meaning |
|---|---|
| `-p <intent>` | What to ask. `-p -` reads it from stdin. |
| `--project <dir>` | The project folder (default: the working directory). |
| `--mock` or `--provider <preset>` | The demo provider, or a provider preset (`--base-url`, `--model` and `--thinking` refine it). |
| `--key-env <VAR>` | The environment variable that holds the key (default `CAOTANG_API_KEY`). There is no flag for the key itself: it would show in `ps` and in your shell history. |
| `--permission <mode>` | `read-only` (default): every card is cancelled. `auto`: a change that needs no card runs, every card is cancelled. `approve-all`: every card is approved as shown, and a draft the provider cut off never is. |
| `--approve-tools <tool,...>` | With `approve-all`: approve a card only if every step is one of these tools. A card with any other step in it is cancelled, whole. |
| `--write` | Save the folder after the turn. Needs `auto` or `approve-all`. |
| `--plan-file <plan.json>` | Run a plan you wrote, `{ "steps": [{ "tool", "params", "expect" }] }`, with no planner call. |
| `--output-format` | `text` (default), `json` (one object when the turn ends) or `stream-json` (one line per event, a `decision` line for each card, then the result). |
| `--max-model-calls <n>` | The most model calls a turn may make (default 8). |

Standard output carries only the chosen format; progress and notes go to standard error. The exit code is **0** when the turn is done, **1** for an internal error, **2** for a wrong command line or a folder that holds no project, **3** when another writer (the app, or `caotang-mcp serve`) holds the folder, **4** when the turn needs input (a card was cancelled by the permission mode, a bound was reached, or the provider failed), **5** for a conflict, **6** when verification failed, and **130** and **143** after SIGINT and SIGTERM. The undo history of a `--write` run ends with the command, so keep the folder in git. `caotang mcp serve` starts the MCP server with the same flags as `caotang-mcp serve`. `caotang scan` runs the continuity checks without a model; see [Continuity checks in CI](#continuity-checks-in-ci). `caotang replay <trace.jsonl>` replays a recorded turn, or one of its model calls, against another model on a copy of the project: it prints the estimate and waits for `y` before it sends anything, `--mode turn` re-runs the whole turn and `--mode cassette` answers from the recording with no key, and nothing is written to the folder.

## Continuity checks in CI

`caotang scan` runs the deterministic checks of the Findings tab on a project folder, with no browser, no model and no key, so a project kept in a Git repository can be checked every night or on every pull request that touches the manuscript.

```sh
node dist/caotang.mjs scan --project ~/Writing/my-novel                          # a report in the terminal; exit 7 if an error is open
node dist/caotang.mjs scan --format github --fail-on warning --summary ../report.md  # annotations on the files, the Markdown report in a file outside the folder
```

| Flag | Meaning |
|---|---|
| `--project <dir>` | The project folder (default: the working directory). |
| `--scope <scope>` | `full` (default) or `changed`. `full` reads every document; `changed` only those edited since the last saved run. Without `--write` that run never advances, so CI uses `full`. |
| `--checks <id,...>` | Run only these checks, such as `presence.expected,timeline.overlap` (default: all of them). |
| `--format` | `text` (default), `markdown` (the coherence report), `json`, or `github` (one workflow command per finding, so each shows on its file and line). |
| `--fail-on <level>` | `error` (default), `warning`, `info` or `never`: the severity at which an open finding fails the run. |
| `--write` | Save `coherence.json` with this run in it. Without it the folder is only read, and every file in it is byte-identical afterwards. |
| `--summary <file>` | Also write the Markdown report to this file. It is appended to only when the path resolves to the same path as `$GITHUB_STEP_SUMMARY`, so it can follow other steps; any other file is written whole. Without `--write`, `--summary` must name a file outside the project folder. |
| `--help`, `-h` | Print the usage and exit 0. |

The exit code is **0** when the scan is clean or `--fail-on never` is set, **7** when an open finding is at or above `--fail-on`, **8** when none is, `--fail-on` is not `never`, and a document or codex file is not UTF-8 text and so was not checked (the output names it and the scan is partial), **1** for an internal error, **2** for a wrong command line or a folder that holds no project, and **3** when another writer holds the folder (only with `--write`, which takes the folder's lock). A finding you dismissed or marked fixed in the app, and committed in `coherence.json`, neither prints nor fails the run; a `coherence.json` that cannot be read is not repaired, the findings are computed again, and the output says its dismissals are lost. The scan runs the dialogue checks too. It reads a document in the file where the project keeps it, so a finding in a screenplay lands on its `.fountain` file and one in a dialogue container on its `.ink` file.

**The workflow.** [docs/ci/continuity-scan.yml](ci/continuity-scan.yml) is a GitHub Actions workflow to copy to `.github/workflows/` in your project repository. It runs nightly, by hand and on pull requests that change `docs/`, `codex/`, `caotang.json` or `coherence.json`. The project folder must be the root of the repository: the scan step passes no `--project`, and the paths filter assumes the root, so for a project in a subfolder add `--project <dir>` to that step and the folder to the filter; it asks for `contents: read`, holds no secret, and never uses `pull_request_target`. It does not run `npx`: it downloads `caotang.mjs` from a Caotang release and checks it against the SHA-256 written in the file, which the release lists in `SHA256SUMS`. The template is pinned to release [v0.1.0](https://github.com/nattiini45/caotang/releases/tag/v0.1.0), so it works as copied; to move to a later release, set the version and the hash together from that release's `SHA256SUMS` (`pnpm --filter @caotang/cli build` writes the same file locally).

**What it prints.** Annotations and the job log carry short quotes from your manuscript, because a finding quotes the passage it is about. On a public repository anyone can read them. If that matters, keep the repository private or run the scan with `--format text` in a step whose output you do not publish.

**No model review in CI.** CI runs the deterministic checks only. A model review there is not offered: it would need a key in the repository's secrets, which is the one place a key would leave your device, and a spend on a schedule. If it is ever added it will sit behind the per-task opt-in and call cap that recurring tasks have, with a separately scoped key and a read-only tool allowlist.

## Scripting Caotang

The agent can also run from a Node script, a CLI or CI, against a project folder, with an approval policy in place of the cards. The package is `@caotang/sdk`, and its [README](../packages/sdk/README.md) has three examples: the demo provider, a read-only review with your own key, and an approve-everything run that writes the folder. Changes stay in memory until you save, `diff()` shows them first, and the key is held in memory and sent only to your provider.
