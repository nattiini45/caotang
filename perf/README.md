# Performance harness (#396)

Measures the built web app and the desktop shell on the seeded 300,000-word fixture (#395) and compares the result with budgets and with `main`. `docs/architecture/perf.md` is the contract; this file is how to run it and what the committed numbers were measured with.

## Quick start

```sh
pnpm build
node perf/run.mjs --surface web --out .local/perf-results          # light web profile → web.json
pnpm --filter @caotang/mcp-server build
pnpm --filter @caotang/desktop-shell build
pnpm --filter @caotang/desktop-shell exec install-electron
node perf/run.mjs --surface desktop --out .local/perf-results      # light desktop profile → desktop.json (xvfb-run -a on Linux)
CAOTANG_PERF_SOAK_MS=45000 node perf/run.mjs --surface soak --out .local/perf-results --profile nightly   # shortened soak → soak.json
node perf/compare.mjs --head-dir .local/perf-results --mode nightly --report-only
```

`perf/run.mjs` generates the fixture from `tools/perf/make-fixture.ts --seed 395` into `.local/perf-fixture-396` (ignored by git — the fixture is data and is never committed), serves the built `apps/desktop/dist` on an ephemeral loopback port for the web surface, and runs the `perf` Playwright project (`--project=perf --workers=1`). It takes `--surface web|desktop|all|soak`, `--out <dir>`, `--app <checkout>` (which checkout's build is measured; the harness and generator come from the script's checkout), `--fixture <dir>` and `--profile pr|nightly`. `CAOTANG_PERF_DEBUG=1` prints step timings and appends them to `CAOTANG_PERF_TRACE_FILE`.

## What is measured, and how

- **Typing latency** — 190 characters typed at the end of a new paragraph in Scene 151 (12,000 words, the largest scene of the fixture), one key every 30 ms. A keydown probe in the page measures each key: a bubble-phase `keydown` listener on `window` (after the editor's handlers) takes the event's high-resolution `timeStamp` and queues a microtask recording `performance.now() - timeStamp` — the keystroke's processing time up to the microtask checkpoint, before any rendering step and without a vsync wait, at sub-millisecond resolution. p50/p95/p99 are nearest-rank over those samples, one per typed key. Event Timing (`durationThreshold: 0`, which Chromium clamps up to 16 ms, and whose duration is a next-paint that includes the frame wait) and a CDP `devtools.timeline,toplevel,blink.user_timing` trace (`typingTraceMaxTaskMs`, `typingTraceTasksOver50Ms`) run beside it as cross-checks only: neither can express a sub-16 ms keystroke.
- **Longest task** — the larger of any `longtask` and any `long-animation-frame` duration observed while typing (0 when none reached 50 ms).
- **Cold start to interactive** — wall clock from before the browser or Electron process is spawned to the projects screen's **Open a folder** button visible, every run a fresh profile; 5 browser starts and 3 Electron starts. The web build's in-page navigation time is recorded beside it.
- **Memory** — web: CDP `Performance.getMetrics` `JSHeapUsedSize`; desktop: the sum of `memory.workingSetSize` over every process in `app.getAppMetrics()`, with a per-type breakdown. `memoryAfterTypingMb` is informational; the gate is the soak.
- **Soak** — the web build and the desktop shell stay open side by side in Scene 151 while a four-letter word is typed and deleted every interval. Memory is sampled at the first checkpoint (10 minutes in the full 30-minute soak) and at the end; `memoryGrowthPct` is the relative change. `CAOTANG_PERF_SOAK_MS` shortens it locally and scales the first checkpoint to a third; `soakMinutes` and `firstCheckpointMinutes` in `soak.json` say what ran.

Every measurement runs in the Classic interface with the interface language en-US (the browser context is pinned to `en-US`, and the shell is launched with `--lang=en-US`), so a German desktop measures the same text as an English CI runner.

## Budgets and failure rules

`perf/baseline.json` holds the desktop epic's gates (#16) and the rules:

| Metric | Budget | Ceiling (1.5×) |
| --- | ---: | ---: |
| Typing p95 | ≤ 16 ms | 24 ms |
| Typing p99 | ≤ 33 ms | 49.5 ms |
| Longest task in typing | ≤ 50 ms | 75 ms |
| Cold start p50 | ≤ 1500 ms | 2250 ms |
| Cold start p95 | ≤ 2000 ms | 3000 ms |
| Memory after 10 min (soak) | ≤ 450 MB | 675 MB |
| Memory growth over the soak | < 5 % | 7.5 % |

- **Pull-request A/B** (`--mode ab`): main's build and the pull request's build are measured in the same Linux job. A metric fails on a regression over 10 % against main, or on a value over its 1.5× ceiling while main was inside the ceiling. When main is already over the ceiling the row reads `over` and only the regression fails. A non-zero value against a zero base is a regression shown as `from 0`; zero against zero is unchanged. The soak rows are left out of the A/B table, and main must have both surfaces' results. The table is posted as a pull-request comment for same-repository pull requests and written to the job summary.
- **Nightly** (`--mode nightly --report-only`): each row reports `within`, `over`, `ceiling` or `regression` against the budgets; the soak is recorded to the history, and the leg fails only when a required measurement is missing. The pull-request A/B is the gate.
- A gated metric that was not measured is a failure, and both surfaces must have results: a missing `web.json` or `desktop.json` fails the run (and so does a missing `desktop.json` of main in the A/B). The soak metrics are optional in the pull-request profile (it skips the 30-minute soak) and required in the nightly profile.
- Changing a budget is a decisions change (`docs/decisions.d/`): say why in the pull request and in the fragment.

## Committed baseline

Measured on 2026-12-26 with the working tree of this pull request (branch base `a42b3e2f6`) on **win32 10.0.26200 (x64), 32 logical CPUs (AMD Ryzen 9 3950X), 63.9 GB RAM, Node v24.19.0, Chromium 153.0.8010.12 headless, Electron 45.4.1**:

| Metric | Budget | Web (headless Chromium) | Desktop shell (Electron) |
| --- | ---: | ---: | ---: |
| Typing p50 (keydown probe) | — | 0.7 ms | 1.1 ms |
| Typing p95 (keydown probe) | ≤ 16 ms | 1.1 ms — within | 1.8 ms — within |
| Typing p99 (keydown probe) | ≤ 33 ms | 2.9 ms — within | 2.5 ms — within |
| Longest task in typing (longtask / LoAF) | ≤ 50 ms | 111.4 ms (109 / 111.4) — over | 121.1 ms (118 / 121.1) — over |
| Event Timing keydown p95 (next-paint, coarse cross-check) | — | 80 ms | 104 ms |
| Trace max RunTask (cross-check) | — | 81.1 ms (65 tasks over 50 ms) | 90.3 ms (189) |
| Cold start p50 | ≤ 1500 ms | 694.2 ms | 1074.8 ms |
| Cold start p95 | ≤ 2000 ms | 821.3 ms | 1346.9 ms |
| Memory after typing (info) | — | 47.3 MB JS heap | 761.8 MB working set (browser 131, GPU 119, utility 165, tab 347) |
| Soak, 45 s shortened: first checkpoint → end | ≤ 450 MB; < 5 % | 62.4 → 36.1 MB (−42.2 %) | 686.2 → 702.5 MB (+2.4 %) |

These are the branch's recorded numbers, not a pass: keystroke processing (the keydown probe) and cold start are within the epic's budgets on this host, while the longest typing task (over 50 ms in the 12,000-word scene) and the shell's summed working set are above budget. The host was shared while measuring, so cold start and long-task counts drift between runs; the probe's typing numbers (0.7–2.9 ms) stay well under 16 ms. The harness reports what it measures honestly; the pull-request A/B fails on a regression against main or a new breach of the 1.5× ceiling, and the nightly run records the trend. The full 30-minute soak runs in CI (`.github/workflows/perf.yml`) on ubuntu-latest, windows-latest and macos-14 and appends to `perf/history.jsonl`; the committed soak row above is the 45-second shortened run that exercised the same loop locally.

## CI jobs and what they cost

- `pull-request` (every pull request, ubuntu-latest): installs and builds `main`'s tree and the pull request's tree (web app, MCP bundle, desktop shell), installs Chromium and Electron, and runs the web and desktop scenarios on both sides. About 12–15 minutes of runner time per pull request. Same-repository pull requests get the table as a comment; forks (whose token is read-only) get it in the job summary and the `perf-results-pull-request` artifact. An Electron upgrade is a pull request like any other and gets the same desktop A/B run.
- `nightly` + `history` (schedule and manual dispatch): ubuntu-latest, windows-latest and macos-14, each building once, running the light profile and then the 30-minute soak (web and desktop together, so the 30 minutes is paid once per leg). About 45 minutes per leg plus a one-minute history job — roughly 2.25 runner-hours a night; at GitHub's private-repository multipliers (Linux 1×, Windows 2×, macOS 10×) that would be about 9.75 billable hours, while standard runners for public repositories are not billed.
- The `history` job merges the three legs' `history-entry.jsonl` files into `perf/history.jsonl` on the `perf/history` branch and opens or updates a single rolling pull request for it; it never pushes to `main`.

## Limits

- CI Linux runner numbers and the reference laptop (Windows) / M-series Mac named in the epic are different machines: use the A/B columns for regressions and treat the committed baseline as one recorded reference, not a universal threshold.
- The web build's memory is V8's JS heap, not process RSS; the 450 MB gate is written for the shell's working set, and the web row is reported against the same budget as a heap reading.
- The shell's working set sums every Electron process and counts shared pages per process, so it reads higher than a single-process RSS would.
- Headless Chromium repaints differently from a headed window; both sides of an A/B run on the same runner in the same headless mode.
