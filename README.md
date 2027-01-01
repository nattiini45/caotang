# Caotang

A local-first writing studio for long fiction, with an AI agent that works under your approval.

Caotang is a studio for novels and other long-form writing, and for the screenplays, interactive dialogue, storyboards and comics a writer makes from them. Your manuscript is kept in the browser or in a project folder you choose, and goes only to services you connect. An AI agent can work in it through the app's own commands: it proposes a plan, you approve or change it, and each turn that changes the project leaves a checkpoint you can restore.

![Caotang's Modern interface: a scene on a page of paper over a harbour wallpaper, with the views along the bottom](docs/images/modern.webp)

![Caotang's Classic interface: the binder on the left, the scene in the middle and the inspector on the right](docs/images/classic.webp)

## Contents

- [Try it](#try-it)
- [Features](#features)
- [Privacy and your data](#privacy-and-your-data)
- [Requirements](#requirements)
- [For developers](#for-developers)
- [Command line, MCP server and CI](#command-line-mcp-server-and-ci)
- [Documents](#documents)
- [Licence](#licence)

## Try it

- **In the browser.** [caotang.app](https://caotang.app/) is the landing page, and [caotang.app/app](https://caotang.app/app/) opens the studio. There is no account to make, and where the browser offers **Install** or **Add to Home screen** the studio opens as an app of its own. The built-in demo provider lets you try the agent without a key.
- **On the desktop.** Caotang for desktop is the same studio in a window of its own, for Windows, macOS and Linux. Download it from the [releases page](https://github.com/nattiini45/caotang/releases); the packages are unsigned for now, and [docs/INSTALL.md](docs/INSTALL.md) walks through the first open on each platform and how to check the download.
- **From the command line and other AI tools.** Each release also carries `caotang.mjs`, the command-line bundle, and `caotang-mcp-<version>.mcpb`, an MCP bundle that hosts such as Claude Desktop install, with their SHA-256 in `SHA256SUMS`. See [Command line, MCP server and CI](#command-line-mcp-server-and-ci).

Caotang is free and MIT-licensed. No account is needed, and there are no subscriptions and no credit meters. If you use a model provider, you pay that provider directly.

## Features

The [writer's guide](docs/USER-GUIDE.md) describes every feature in detail, and its last section lists what is not in this build yet.

### Projects and the binder

Create, open, rename and remove projects, and set the title, author, language, ISBN and cover. The binder holds the manuscript as parts, chapters and scenes, and a research section that is never compiled. Drag to reorder, set a status or a label, filter by text, status, label, word count, keywords or date, and save filters. The footer keeps word goals with deadline pacing, weekly and monthly goals, a sprint timer and a writing history.

### Corkboard, inspector and timeline

The corkboard shows a chapter's scenes, or the manuscript's chapters, as index cards in three sizes, with card pictures. The inspector holds each item's synopsis, notes, keywords, goals, codex links and scene declarations: point of view, story day, duration, prologue or epilogue part, threads and who knows what. The timeline lays scenes out by story time, reading order or both, with custom calendars, an editable Agenda table, and edits you propose first and apply as one undoable step.

### The codex

Characters, places, objects, lore, subplots and other entries, with aliases, typed detail fields, include policies for the agent, external research references, and relations between entries shown as a list or a graph. Each entry lists the documents its name appears in.

### Editors

- **Prose.** Scenes are Markdown and save as you type, with word counts, a daily target, focus mode, footnotes and inline pictures.
- **Screenplays.** Scenes in Fountain, with Script, Source and Pages views, and Fountain and Final Draft import and export.
- **Dialogue.** Branching dialogue as Ink stories, with an outline, a branch graph, findings and line ids.
- **Storyboards.** Shot cards with pictures, an animatic total, script coverage, and video prompt packs for several video models.
- **Comics.** Comic books, scripts and editable pages with panels, pictures and balloons.
- **Pictures.** A picture board for every picture in the project, linked to documents and paragraphs, with reviewed handwriting transcription into Research.

### Findings

A quick consistency scan of the manuscript against the codex and your scene declarations, and a model review that runs only after you approve its plan. Findings quote their passages; dismiss one with a reason, mark it fixed, or send it to the agent.

### Compile and export

- **Prose:** Markdown, plain text, Word (`.docx`), EPUB, a paginated prose PDF, and a web article, RSS and Atom feeds for publishing.
- **Screen and media:** Fountain, Final Draft (`.fdx`), a screenplay PDF, Ink JSON, dialogue tables and shot lists as CSV or `.xlsx`, video prompt packs and a storyboard contact sheet PDF.
- **Comics:** comic PDF, CBZ and fixed-layout EPUB.
- **Audio and video scripts:** line-level editing and an episode view with segments, timings and runtime totals, plus show notes, a transcript, a teleprompter, a VO script as CSV or `.xlsx`, WebVTT captions, a chapters file and a podcast feed.
- **Timeline and review:** the timeline as CSV, `.xlsx`, SVG or PDF, and the coherence report as Markdown or JSON.

Saved recipes keep your export settings, and a preview shows what goes in before you compile.

### Imports

Bring writing in from Word (`.docx`), OpenDocument (`.odt`, `.fodt`), plain text, RTF and RTFD, HTML (including a Google Docs web-page zip), EPUB and Archive of Our Own downloads, each through a preview that proposes chapters and scenes before one undoable import. Screenplays come in from Fountain, Final Draft and Highland; dialogue from Ink, Twee 3 and Inklewriter; captions from SRT and WebVTT as an audio script episode; and a Kanka campaign export as codex entries. Whole projects move as `.caotang` bundles.

### The agent

- **Plan, approve, restore.** The agent proposes plans and drafts that wait for your approval, while small changes apply at once. Each turn that changes the project leaves a checkpoint, and an agent run keeps a restore point before its first write.
- **Modes and rules.** Plan only, Ask, Accept edits or Auto decide who answers its cards. Per-folder rules keep text read-only or hidden from the agent.
- **Goals.** A goal run works toward deterministic checks within limits you set, with an optional independent review.
- **Background work and helpers.** Long plans run in the background and wait for review; helper agents read chapters and only suggest.
- **Skills and macros.** Skills are reusable writing instructions kept as standard Agent Skills folders, read and approved before use. Macros replay a plan you approved with new values.
- **Hooks.** Write a check the agent is held to, such as a word it must not use, a status it must not touch, a length it must keep or a continuity check it must pass. A hook never approves anything.
- **Instructions and memory.** Standing instructions in `CAOTANG.md` ride every request, and the agent's notes are plain files you can read and edit. Sessions keep conversations per project, with a summary for long ones.
- **MCP tools.** Connect Model Context Protocol servers; their tools and prompts are reviewed before use, you can attach a listed resource or run a reviewed prompt yourself, and any tool call that is not a trusted read waits for your approval.
- **Your own provider.** Presets cover the major providers (Anthropic, OpenAI, Google, xAI, Mistral, DeepSeek, OpenRouter and more), local servers (Ollama, LM Studio, llama.cpp) and any OpenAI-compatible endpoint. The Chat, Drafting and Background roles can each use their own profile, with fallbacks. A Trace tab shows what each turn sent and received, and usage and cost are recorded per turn.

Adding a provider is a key and one press: paste an API key in **Settings › Providers**, Caotang recognises the provider, lists the models the key can use, and a press on one makes it the agent's model. How many requests run at once and prompt caching are settled automatically, per provider and model. Model lists and save-time provider checks are not part of the request limit and can overlap a completion. None of this starts parallel work or grants permissions.

### Two interfaces

**Modern** shows the page and a few glass controls and brings the rest in when you ask: a sidebar for the binder, findings and agent, a search and command palette, and a phone layout. **Classic** keeps the binder, editor and inspector side by side. Both do the same things, and you switch in **Settings › Appearance** at any time.

### Languages

The interface is available in English and German, with live switching and right-to-left support built in. The German translation is machine-assisted and not yet reviewed by a native speaker; [TRANSLATING.md](TRANSLATING.md) explains how to add a language.

### Caotang for desktop

The desktop app keeps projects in folders you choose, stores provider keys and MCP tokens in your operating system's keychain, makes provider calls natively so a provider a browser cannot reach still answers, can serve the open project over MCP, and has native menus, `caotang://project/<id>` links, the system Save dialog and an optional tray.

## Privacy and your data

- **Where your writing lives.** Projects live in your browser's storage, or in a project folder on disk (Chrome, Edge and the desktop app). A `.caotang` bundle is the same project zipped, to back up or move between browsers. Project files are plain text: Markdown, Fountain, Ink and JSON.
- **No account needed.** The web app is static files, with no sign-in and no server behind it. There is no telemetry and no analytics.
- **Your key stays yours.** Provider keys are sealed in the browser with a key the page cannot export, or kept in the keychain by the desktop app. They never go into a project, a bundle, an export or a log.
- **What leaves your machine.** When the agent works, the text it needs goes to the provider you chose, and nothing goes to MCP servers you have not connected. Local model presets keep the text on your computer, and the demo provider makes no network request.
- **Account projects in the desktop app.** **File › Account projects…** is off until you enter the address of an account server. Projects you open from that account are saved to that server, end-to-end encrypted; connecting does not upload the projects on your computer.

[docs/REFERENCE.md](docs/REFERENCE.md#your-key-and-your-privacy) and [SECURITY.md](SECURITY.md) give the full picture.

## Requirements

- **A current browser.** Opening and saving a project folder needs Chrome, Edge or another Chromium-based browser; other browsers use in-browser projects and bundles.
- **A window at least 960 px wide** for the desktop layout. Below that Caotang uses a narrow phone layout, tested in an emulated browser.
- **For development:** Node.js as the `engines` field of [package.json](package.json) allows (22.19 or later in the 22 line, 24, or 26 and later) and pnpm 12.9.1, pinned in `packageManager`.

## For developers

```sh
corepack enable        # on Node 22, first: npm install --global corepack@0.34.3
pnpm install
pnpm dev               # the app at http://127.0.0.1:5173
pnpm verify            # lint, typecheck and unit tests: the pre-PR gate
pnpm build             # the production build in apps/desktop/dist/
pnpm test:e2e          # the Playwright suite (pnpm exec playwright install chromium once)
pnpm eval:record --task <id|all> --preset <id>   # record golden-task cassettes locally; needs a key
pnpm eval:bench --models <preset:model[,…]>      # benchmark models locally; needs keys
```

Tests run against the built-in mock and demo providers and never need a key. The real-key provider round runs only with `CAOTANG_SMOKE=1`; without it the suite reads no key and never opens `caotang.env`, so a key file on your machine cannot make `pnpm test:e2e` spend.

Start with [CONTRIBUTING.md](CONTRIBUTING.md), then [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), the module specs in [docs/architecture/](docs/architecture/) and the standing decisions in [docs/decisions.md](docs/decisions.md). [TRANSLATING.md](TRANSLATING.md) covers interface languages, [SECURITY.md](SECURITY.md) the security model and how to report a vulnerability, and [docs/ROADMAP.md](docs/ROADMAP.md) what comes next.

### Self-hosting

Caotang is static files: serve `apps/desktop/dist/` over HTTPS from the root of an origin, or build for a sub-path with `CAOTANG_BASE`. [docs/REFERENCE.md](docs/REFERENCE.md#self-hosting) has the headers and server examples.

## Command line, MCP server and CI

### Caotang as an MCP server

Caotang can serve a project folder to another AI tool over the Model Context Protocol, read-only unless you allow writes. External writes are staged in an agent session and committed as one reviewed change; a direct write outside a session is off unless explicitly enabled. Build it with `pnpm --filter @caotang/mcp-server build`, pack the installable bundle with `pnpm --filter @caotang/mcp-server run pack`, or take the `.mcpb` from the latest release. [docs/REFERENCE.md](docs/REFERENCE.md#caotang-as-an-mcp-server) and [packages/mcp-server/README.md](packages/mcp-server/README.md) have the details.

### Caotang from the command line

`caotang agent` runs one turn of the agent on a project folder, read-only unless you pass `--write`, and `caotang replay` replays a recorded turn against another model. The flags and exit codes are in [docs/REFERENCE.md](docs/REFERENCE.md#caotang-from-the-command-line), and [`@caotang/sdk`](packages/sdk/README.md) runs the agent from a Node script.

### Continuity checks in CI

`caotang scan` runs the Findings tab's deterministic checks on a project folder with no model and no key, and [docs/ci/continuity-scan.yml](docs/ci/continuity-scan.yml) is a GitHub Actions template for it. See [docs/REFERENCE.md](docs/REFERENCE.md#continuity-checks-in-ci).

Not in this build yet: a signed desktop release. [docs/USER-GUIDE.md](docs/USER-GUIDE.md#what-is-not-in-this-build-yet) lists what is still missing.

## Documents

- [docs/USER-GUIDE.md](docs/USER-GUIDE.md): the guide for writers.
- [CHANGELOG.md](CHANGELOG.md): what each release contains, and its known limits.
- [docs/REFERENCE.md](docs/REFERENCE.md): building, self-hosting, testing, the project format, the MCP server and the command line.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/architecture/](docs/architecture/): the module map and one spec per module.
- [docs/ROADMAP.md](docs/ROADMAP.md) and [docs/decisions.md](docs/decisions.md): what comes next, and the standing decisions.

Caotang was built with AI coding agents under the owner's direction. Every decision tagged [owner] in [docs/decisions.md](docs/decisions.md) was made by a person.

### Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org). It will cover the Windows builds of Caotang for desktop once SignPath Foundation accepts the project. Authors, reviewers and approvers: [@nattiini45](https://github.com/nattiini45). This program will not transfer any information to other networked systems unless specifically requested by the user or the person installing or operating it. [docs/CODE-SIGNING.md](docs/CODE-SIGNING.md) is the full policy.

## Licence

Caotang is released under the MIT License, copyright The Caotang Authors. See [LICENSE](LICENSE). [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) lists the third-party packages in the builds, with their licences.
