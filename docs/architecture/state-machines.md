# State machines

## Save channels

`save.channel` is the shared serialized queue for findings, tasks and app settings (`apps/desktop/src/app/save-channel.ts`). Its stable snapshot is `idle`, `writing` with a pending count and the last refusal, or `failed` with the refusal. Enqueue is synchronous; settlement records the write's refusal or clears it on success. Unexpected rejected writes become a refusal without poisoning later queued work. All transitions notify save subscribers; `settled()` awaits the writes already queued. No channel state is persisted.

The session joins the channels with project persistence and pending editor text, using conflict > failed > saving > saved. Failure stays visible while a retry runs. It publishes failed channel names separately for localized wording in both shells. Settings enter through the session defaults and unsubscribe when the session closes; value subscribers still see durable-only preferences only after commit. The owning contracts are [ui-modules.md §§5.1, 5.3](ui-modules.md#53-browser-storage-persistence) and [extensibility.md §8](extensibility.md).

Undo returns its own `done|empty|failed` outcome, with the failure message attached, rather than leaving a mutable last-error string for a later reader. Restore consumes the same result internally; undo journals and project records are unchanged.

A document's retained `RevisionConflictError` makes the Documents source failed even while a newer edit is pending or an unchanged-body flush has made it clean. This reads `lastError`, not the lifecycle or dirty flag, and clears only when autosave clears that error. Both shells name Documents and direct the writer to copy unsaved text somewhere safe before reloading; they offer no bundle backup for this failure because a bundle may omit conflict-held text. This does not stop the tab or change the autosave scheduler.

Lifecycle contracts use `@caotang/machine`, a dependency-free leaf package. A machine has a `kind`-keyed state union, a `type`-keyed event union, a pure step and a transition table exported as data. The table is the shared vocabulary for code, tests, documentation and agents, not an actor runtime. The kit owns no clock, timer, storage, effects or subscriptions.

## Contract and API

The runtime entry point exports only `MachineTable`, `Machine`, `defineMachine`, `canMove` and `assertNever`:

```ts
interface MachineTable<S extends { kind: string }, E extends { type: string }> {
  readonly id: string;
  readonly initial: S['kind'];
  readonly final: readonly S['kind'][];
  readonly on: {
    readonly [K in S['kind']]: { readonly [T in E['type']]?: readonly S['kind'][] };
  };
}
interface Machine<S extends { kind: string }, E extends { type: string }> {
  readonly table: MachineTable<S, E>;
  step(state: S, event: E): S;
}
function defineMachine<S extends { kind: string }, E extends { type: string }>(
  table: MachineTable<S, E>, step: (state: S, event: E) => S,
): Machine<S, E>;
function canMove<S extends { kind: string }, E extends { type: string }>(
  table: MachineTable<S, E>, from: S['kind'], event: E['type'],
): boolean;
function assertNever(value: never): never;
```

`defineMachine` pairs the table with the supplied step; it does not interpret or validate transitions at runtime. A step returns a new state for an accepted change and the identical input object for an unlisted event. Listed targets include the source kind when an event can update payloads without changing kind. Multiple targets describe payload-dependent branches. An empty target list has the same meaning as an unlisted event.

Every state kind has a row, including final states with empty rows. A final state has no listed exits, including self-transitions. A state that can reset is not final, even if its name is `finished`. `initial` is a kind, not a state factory; the owner creates the initial payload. Use `assertNever` at exhaustive switch boundaries so adding a variant requires handling it.

`canMove` says whether the source row lists at least one target for the event. It is a guard for classes whose async effects stay with their owner, not a payload validator or a target selector. Callers retain responsibility for interpreting the event, selecting a listed target and preserving their persistence boundary. The kit does not run effects, replace the command bus or authorize project writes.

## Exhaustive sample checks

Only `@caotang/machine/testing` exports the test helper:

```ts
function checkMachine<S extends { kind: string }, E extends { type: string }>(
  machine: Machine<S, E>, samples: { states: S[]; events: E[] },
): string[];
```

An empty diagnostic list means every supplied state/event pair agrees with the table. The helper requires a sample for every state row and every declared event, validates initial/final kinds and target rows, checks graph reachability of every non-final state from `initial`, and rejects exits from final states. A step that throws is a diagnostic, so a single exception does not hide other failing pairs. An unlisted pair must return the identical state, not a copy with the same kind.

The event union is erased at runtime, so supply every event variant, including events absent from all rows. Include multiple payloads for guards, deadlines and other branches; the checker tests supplied samples, not all possible values, and does not prove that every listed target is exercised. Reachability is a property of the declared graph, not proof that a particular payload can traverse it. Keep scenario tests for async races, effect ordering and domain invariants. Test helpers never load from the runtime entry point.

## Registration and generated documentation

`test/state-machines.registry.ts` imports each converted table explicitly. Register a table when its conversion lands; do not list planned machines as implemented. `test/state-machines.test.ts` renders the registry through `test/state-machines-render.ts` and compares the exact bytes with [state-machines.tables.md](state-machines.tables.md). Duplicate IDs are refused. Machines, state rows, events, final kinds and target lists are sorted without depending on the host locale.

After changing a registered table, regenerate and run its model tests:

```sh
UPDATE_STATE_MACHINES=1 pnpm exec vitest run test/state-machines.test.ts
pnpm verify
```

The generated table is not a second specification to edit. Add the machine's events, persistence boundary and owning spec here, and change its owning spec deliberately when behavior changes. Agent-facing machines may publish transitions through the trace and UI-only machines may expose `data-state`; the kit itself emits nothing and adds no trace or project-format fields.

## Registered machines

### `editor.store-rebase`

Owner: `apps/desktop/src/app/store-rebase.ts`, interpreted by `components/use-store-rebase.ts`; contract: [editor-engine.md §9](editor-engine.md). Idle, synced, rebasing and failed retain the last successful store mark. Begin owns a generation and target; land and fail accept only that generation. Acknowledge and invalidate supersede pending work, including own writes and teardown. The hook also compares the live store mark before landing, so it does not depend on React effect timing to reject stale results. The three editor views publish readiness through `data-editor-state`; save/conflict state and every saved format remain unchanged.

### `editor.session`

Owner: `packages/editor/src/tiptap/session.ts`, interpreted by the Tiptap adapter; contract: [editor-engine.md §§7–9, 15](editor-engine.md). Ready accepts a user- or agent-lane load; loading owns the generation until it lands or fails, and only that generation can return to ready. A newer load replaces ownership and destroyed is final. Mounted review mode and the local/autosave unsaved source belong to the same session. The editor root publishes `data-state`; no project, history, task, settings, trace or run-log format changes.

### `project.session`, `app.boot` and `demo.start`

Owners: `apps/desktop/src/app/session-handle.ts`, `boot-phase.ts` / `use-boot-phase.ts`, and `demo-start.ts`; product contracts: [ui-modules.md §§5.3–5.4](ui-modules.md#53-browser-storage-persistence), [project-format.md §8](project-format.md#8-runtime-store-vs-artifact-explicit-split) and [timeline.md §4.4](timeline.md#44-the-tray).

Each project session has a `SessionHandle`: `opening` accepts `opened`, `opening|open` accept `close`, and `closing` accepts `closed`. Closed is terminal. `closeSafely()` claims closing synchronously and shares one promise across every caller. It attempts settlement and cleanup even when either rejects, returns the first failure, and gives the lease back only after cleanup. App switching, returning to Projects and failed opening use this path; `close()` remains a compatibility entry point. Subscriptions, autosave and that session's complete in-memory timeline tray are disposed even after a failed settle or writing-session record. Opening failures retain their original error. Save-channel waits and stopped-tab recovery remain unchanged. Asset-listener cleanup retains its original window/document event targets rather than resolving mutable globals after asynchronous settlement; removing or replacing the host cannot redirect disposal or make it throw.

Boot opens the runtime store and app services concurrently, initializes the saved interface language, then moves through `settling-interface` to terminal `ready`. Ready carries both resources; terminal failure carries its message and newer-store cause together. `useBootPhase()` owns cancellation and the settings-default subscription. The existing interface-default rule, language fallback and fatal help wording are retained. Loading and fatal roots publish `data-state`.

Demo start claims `opening(intent)` synchronously before opening the sample and returns to `idle` on either outcome. Another start cannot replace its intent or create another sample. Home binds opening to its activated control, which retains its label and publishes `aria-busy` with an inline spinner; while that control shows progress, the existing sentence is a visually hidden polite announcement. Continuations without an inline Home control retain their visible status. Other lifecycle controls remain disabled until success or failure. Reduced motion leaves a static arc. No state here is persisted: project, bundle, writing-session, settings, run-log v3 and trace formats are unchanged. Exhaustive table tests cover every pair; rejection and deferred-effect scenarios cover cleanup, first-error precedence and duplicate starts. Browser geometry checks prove the indicator stays in the 390 px viewport in English/German and Classic/Modern.

### `home.pending-open`

Owner: `apps/desktop/src/app/home-open-flow.ts`, interpreted by Home; product contract: [project-format.md §§5, 8](project-format.md). Its single union is `idle|recovery|encoding|differs`; a recovery refusal and named files belong to that recovery. `open-result` selects one question, `resume` consumes an encoding or version question, `recovery-result` retains a refused recovery or hands off to encoding/opened, and `cancel` / `recovery-failed` clear the pending payload. Home publishes `data-state` plus `data-demo-state`, and a synchronous ref guards actions before disabled controls render. Demo completion uses the returned promise, not observing a rendered busy prop. Existing recovery, encoding and folder-version choices, cancellation notes and failure outcomes are preserved. No pending state or new format field is stored.

### `provider.verification`

Owner: `packages/gateway/src/verification.ts`, driven by the app's `ProviderService`; contract: [provider-gateway.md §5](provider-gateway.md#5-structured-output). `check` enters checking with a fresh attempt id; `passed` and `failed` settle only the matching attempt with a timestamp, and `invalidate` returns to unknown after endpoint/model/credential changes. Every state is reusable. Only the non-secret settled metadata lives in the app database; absent, invalid or interrupted data reads as unknown. The response-format cache remains independent and rejects stale save-time results. Active selection and role routing never participate in probe transitions.

Settings subscribes to check transitions and publishes `data-state` per profile, with English/German unverified, checking and retry guidance. No trace, project, bundle, runtime task or run-log format changes. Exhaustive matrix tests cover all events; deferred network tests cover overlapping checks, following turns, explicit choice, stale results and reload compatibility.

### `agent.session-selection`

Owner: `apps/desktop/src/app/agent-session-state.ts`; contract: [agent-harness.md](agent-harness.md#durable-sessions). `load` moves unloaded, ready or failed to loading before any read/write effect. Only the matching request's `loaded` or `failed` result settles it; repeat starts and stale completions leave it unchanged. The controller serializes session switching, forks and deletion, and blocks them during a turn or queued work. A failed action retains the shown conversation and offers retry. The Sessions disclosure publishes `data-state`; the machine is in-memory only. Runtime metadata and settled presentations are committed by the storage owner, not by this reducer.

### `document.autosave`

Owner: `packages/store/src/runtime/autosave-machine.ts`; contracts: [project-format.md §4](project-format.md#4-write-path-atomicity--crash-safety) and [editor-engine.md §9](editor-engine.md#9-autosave-revisions--word-counts). `stepAutosave(slot, event)` returns the next slot and effects; `autosaveMachine` exposes the same step's state projection for exhaustive checks. `open` seeds a quiet slot; `edit` replaces pending text and rearms its window; production events cache a producer's answer without executing it in the reducer. `take` either recognizes unchanged text or starts one guarded write. `written` takes the store's revision and drains a newer edit only after that edit's window expired. `write-failed` retains the newest body and distinguishes a revision `conflict` from an ordinary `error`; it arms no retry. `producer-failed` arms one retry, then stands as an error. `reset-budget` is an explicit flush's new opportunity to read a producer. `reseat` and `reseated` surround the wait for an active write, discard obsolete typing and never move the revision backwards. Window events only describe scheduling; the async owner keeps the actual timer and promise handles.

The five status kinds are reusable, not final: edits, explicit flushes and reseats remain possible. `status()` and `subscribe()` are the typed inspection API, and the editor save lines publish `data-state`. Nothing is logged or persisted by the machine; stored documents, journals, bus parameters and the editor adapter API stay compatible. The exhaustive sample matrix and existing autosave/rebase scenarios cover producer re-entry, newest-body retention, timing and concurrent reseats.

### `findings.review`

Owner: `apps/desktop/src/app/coherence-review-state.ts`, held once by `ProjectSession`; product contract: [coherence.md §6.2–6.3](coherence.md#62-run-scoping-bunshos-three-modes-mapped). `plan`, `dismiss`, `start`, `progress`, `stop`, `done` and `fail` drive the pure step. Only `planned` accepts Start, synchronously before model effects. `running` retains the plan, completed-call count and stop request until the effect settles; cancellation wins over either completion or rejection. Complete results return to idle with a retained summary; stopped, partial and failed outcomes remain until the next plan. No state is terminal because a new review can be planned.

The session owns the abort controller and pending promise, applies complete or partial results through its existing findings queue, and stops and settles the review before closing. Findings subscribes through the session and publishes `data-state`; the workspace keeps Show review and Stop visible outside the tab. There is no new persisted field, trace row, or change to the finding-transition table. Exhaustive table tests cover all event pairs; deferred effects and browser tests cover duplicate starts, remounts, progress, cancellation and outcomes.

### `interface.load`

Owner: `apps/desktop/src/app/interface.ts`; product contract: [ui-modules.md §0](ui-modules.md#0-shared-view-rules-apply-to-all-four-modules). `choose` begins loading from any state, while `loaded` and `failed` settle only a loading state. The asynchronous owner publishes only the latest request's completion. `interfaceStatus()` retains chosen and shown interfaces, with a failure detail only in `failed`; Settings subscribes, publishes `data-state` and offers retry. The existing localStorage key, shell-attribute timing and Classic fallback stay unchanged. Exhaustive model and race tests cover stale success/failure; mounted Settings tests cover announcements, retry and focus return.

### `export.job`

Owner: `packages/exporter/src/export-job.ts`, interpreted by the serial emitter in `emit.ts`. Product contract: [exporter.md §2](exporter.md#2-pipeline-4-stages-all-inspectable). Events are `render`, `write`, `written` and `failed`. Jobs start queued, render every file, then write and append the log; only a successful append reaches written. Render, artifact-write, rollback and log-append failures reach failed. Both outcomes are terminal; retry creates a new job. Written carries actual output paths; failed carries the job's failures. Comic raster aborts during rendering follow the failed path without a partial file.

`job(id)` publishes the current snapshot and `settled(id)` returns its terminal snapshot. The synchronous digest identifies a queued job, not a written file. The Export dialog, SDK final report and MCP confirmed result use that job instead of cumulative failures or queue idleness. The dialog retains its existing running/failed states and Compile retry action. No state or identity is persisted; artifact bytes, compile-log rows and undo ordering are unchanged. Exhaustive model tests, held render/write/log promises, rollback and retry scenarios, comic cancellation tests and browser/host regressions cover the protocol.

### `mcp.confirmation-round`

Owner: `packages/mcp-server/src/confirm.ts`, used by `tools/round.ts`; product contract: [extensibility.md §9](extensibility.md#9-caotang-as-an-mcp-server). A round starts `unasked`; `ask` binds its existing sealed payload in `asked`. An elicitation `answer` becomes `accepted` only for an accept with boolean `confirmed: true`; decline, cancel and other elicitation answers become `declined`, `cancelled` and `not-confirmed`. Missing answers and non-elicitation responses leave it `asked`. The four final decisions absorb every event. Changed arguments bind no prior round and require a fresh question.

Lifecycle tags wrap, but are never added to, the signed `RoundState` payload. `accepted` names the host's answer, not a successful write: preparation and current-project checks can still refuse it. Invalid, expired and foreign seals are rejected by the MCP SDK before this dispatch path, rather than represented as reducer decisions. The nonce ledger still publishes the in-flight answer before a concurrent accepted replay can write again. No request-state bytes, TTL, key handling or persistence change; this is an in-memory decision model, not a durable confirmation store.

### `sdk.writer`

Owner: `packages/sdk/src/writer-stop.ts`, interpreted by `folder.ts`; product contracts: [extensibility.md §9](extensibility.md#9-caotang-as-an-mcp-server) and [agent-harness.md §11](agent-harness.md#11-headless-use). A writer starts `open`. A `drift` event stops it in `drift` or `saved-drift`, depending on whether its own manifest save already completed. A `partial` timeline batch stops an open writer in `partial`, or attaches its recovery words to the existing stop without replacing that cause. A `reload` — the folder read again and taken as this copy's, after a save the host coordinated with — returns any of the four states to `open`, because the stop meant "read the folder again before writing" and the reload is that read. Nothing else reopens a stopped state, and no event but `drift` and `partial` can stop one. The table has no final states because a partial report can still attach recovery information without permitting a write.

`StopReason` is the shared union for these three stopped states. `OpenFolder.changed` and `stoppedError()` remain compatibility projections. The MCP server remembers the announced `StopReason` instead of a second stop flag, and reads `writtenPartway` from the folder's recovery information instead of keeping another copy. Error wording, notification timing and the first stop's precedence stay unchanged. This state is memory only; neither project files nor `.caotang-mcp.lock` change.

### `sdk.events`

Owner: `packages/sdk/src/run.ts`; product contract: [agent-harness.md §11](agent-harness.md#11-headless-use). `end` takes `open` to `ended`; `fail` takes any state to `failed` with the error. This deliberately preserves failure after end and replacement of a failure by a later failure, so no state is declared final. Pushes are accepted only while open. Buffered events drain before an end or failure is delivered.

Pending iterator requests are FIFO, including concurrent `next()` calls. Closing settles every outstanding request after delivering any held events, and iterator return settles that iterator's pending requests with `done`. A failed iterator remains finished for subsequent reads. The table tests cover closure states; scenario tests prove queue ordering, concurrent completion and early return. Nothing is persisted or added to a trace.

### `tab.stop` and `persistence.status`

Owner: `apps/desktop/src/app/tab-stop.ts` and `persistence-model.ts`, interpreted by `Persistence`. Product contract: [project-format.md §4](project-format.md#4-write-path-atomicity--crash-safety) and [ui-modules.md §5.3](ui-modules.md#53-browser-storage-persistence). Each session owns one `TabStop`: `running` accepts `stop(cause)` and becomes `stopped(cause, keptLatest: false)`; only a stopped tab accepts the latest copy's `keep(landed)` result. The cause is `newer-text` or `updated`. The stop cannot reset, but its kept-copy result can change, so it is not a final state. Persistence alone sends these events; the session, pending journal, notice and save wording read that same session's store. There is no page-global cause or current-stop record.

Persistence keeps `idle`, `writing`, `failed(error)` and terminal `conflict(error)`. A write accepts `saved`, `fail` or `stop`; a failed write drops its shadow and retries on the next scheduled pass. Conflict replaces the redundant stopped flag, refuses every later store write, and continues to keep changed words in the unsent copy. Queue coalescing and the stored document shadow stay with the executor. The notice publishes `data-state="stopped"`; the save indicator retains its existing `saved|saving|failed|conflict` contract. The notice stays above other native dialogs, including dialogs arriving later, without unmounting their fields or changing the recovery wording.

The stores and machine states are memory-only. `caotang.unsent.<projectId>` remains the versionless array of `{ stopId, savedAt, documents, origin? }`; no machine state is added to it. A successful latest write counts as kept only while this stop's own entry is still present. Stored projects, bundles and trace formats are unchanged.

### `pending.entry`

Owner: `apps/desktop/src/app/pending-entry.ts`, interpreted synchronously by `PendingJournal`; product contract: [project-format.md §4](project-format.md#4-write-path-atomicity--crash-safety). `empty` accepts `hold(entry)`; `held` and `written` accept newer words, a landed `write`, `prune(storedBody)`, document removal or a return to the stored body (`drop`), and `stop(copyLanded)`. Prune removes an entry only when the store holds its exact body. A stop clears it only when the unsent copy landed. `pruned` and `cleared-for-stop` are final; a later edit creates a fresh slot. A refused storage write leaves the slot held and keeps the journal's existing failure reporting and retry behavior.

The slot's phase is never serialized: `caotang.pending.<projectId>` still stores only `{ docId, body, baseRevision, at }[]`, mutually readable with older builds. Recovery still classifies entries as save, offer or drop before the editor mounts. Kept-word restoration retains the named `RestoreStep` decision (`create|write|done`): retries write an existing empty document rather than creating it twice, and leave a restored document the writer has since edited alone. Entries leave the unsent copy only after the put-back is saved.

### `coherence.finding`

Owner: `packages/bus/src/coherence.ts`; contract: [coherence.md §6.3](coherence.md#63-dismissal-ui-only-and-fixes-agent-proposed). The `open`, `dismissed` and `fixed` events name the requested status. `findingTransition` guards lifecycle functions, bus validation and the store apply through one table; `findingStatusMachine` provides its pure status step. Same-status requests are refused. Dismissal reasons, notes and the agent's postcondition remain domain validation, not table authorization. Upsert retains its existing redetection behavior, including keeping dismissed and fixed findings judged.

The runtime adapter does not add `kind` to a finding or change `coherence.json`. Status undo restores the previous verdict, note and curation stamps through the existing session-only inverse restore table, including absence of `touchedAt`, so Discard run still recognizes an undone first touch. `supersededBy` is reserved and round-tripped, not written by this lifecycle. Exhaustive samples cover every state/event pair; store and browser scenarios cover undo followed by run discard.

### `bus.call-id`

Owner: `packages/bus/src/idempotency.ts`; contract: [command-bus.md §6](command-bus.md#6-idempotency--concurrency). The cache interprets this table around its async effects: `apply` takes an unseen key to in-flight or directly recorded for synchronous execution; `settle` records an in-flight result; `end-turn` forgets either live state. In-flight entries carry a promise, recorded entries carry a result, and absent map entries are unseen. Concurrent async copies share one apply, including reentrant dispatch during the first apply. A synchronous replay of an in-flight call is refused rather than applying twice.

The turn/call key and sorted-parameter fingerprint are unchanged. Mismatched reuse is refused before effects, admission refusals are not cached, and calls without both ids remain unscoped. An unexpected post-admission rejection also settles into a recorded internal error result, so it never strands the key in flight or applies it again. Completing an old promise cannot repopulate a forgotten or replaced turn map. Nothing is persisted or added to traces. The async owner retains its code rather than using a reducer; an exhaustive guard matrix and pipeline scenarios cover the table, replay, mismatch and turn-end boundaries.

### `store.connection`

Owner: `packages/store/src/runtime/transact.ts` (re-exported by `runtime/store.ts`); contract: [project-format.md §4 and §8](project-format.md#8-runtime-store-vs-artifact-explicit-split). `opening` accepts `opened`, `blocked` or `error`; the error branches into a newer-version refusal or the original browser failure. An open connection accepts `versionchange` into stale, or an ordinary `close` into closed. Stale, closed, blocked, newer and failed are final for that attempt. An ordinary close still yields the browser's normal closed-connection error; a stale close retains the specific newer-tab refusal.

A blocked request rejects with guidance to close the other tabs and reload, rather than leaving startup pending indefinitely. IndexedDB cannot cancel that request: a late success is closed immediately and never published as a usable store. The in-memory test factory models the versionchange/blocked handshake, including cooperative close and delayed success. It serializes opens per database through their completion event and rereads the current version after waiting, so a queued lower upgrade cannot downgrade the store or notify a connection before its success handler can install cooperative close. A throwing or explicitly aborted upgrade restores the previous schema/version, fails its request and releases the queue; a failed first creation leaves no database. Closing connections keep their unfinished transactions as blockers until completion or abort has been delivered. Exhaustive samples and connection scenarios cover the lifecycle. State is session-only; the public RuntimeStore API, DB version 4, saved projects and bundles are unchanged.

### `goal.run`

Owner: `packages/store/src/runtime/goal-run-store.ts`; contract: [agent-harness.md §7.2](agent-harness.md). The durable goal record's `status` follows this table: `checkpoint` (re)starts a running or interrupted goal, only a running goal records an iteration or is interrupted, only an interrupted goal resumes, and any goal settles. A settled record accepts only `settle`, which records the latest result, so no state is final. Each store write checks its move with `canMove` and refuses an unlisted one with its existing message, except a row whose status this build does not know, which is moved without the check; the row format is unchanged.

### `asset.staging`

Owner: `packages/store/src/asset-staging.ts`; contract: [pictures.md §6.4.2](pictures.md#642-import-reservation-and-retention-ports-p1-and-p8). Events are `reserve`, `commit`, `release`, `take`, `discard` and `cancel`. Staged and reserved states each have a cancelled variant; only reserved variants carry a reservation id. Commit, discard and take remove a token. The removed variants retain the cancellation result for reservation handles that still reference the entry. All members of a reservation are checked before any token moves, and a foreign reservation cannot commit or release a token.

This is a behavior-preserving conversion: cancellation is observable on an existing reservation even after removal; releasing a live reservation resets cancellation for retry; the legacy single-use `take` still returns cancelled staged bytes. The ten-minute expiry remains the host stager's policy, not a new timer here. Tokens and their state are memory-only, so no picture record, bundle or project format changes. Exhaustive samples include wrong reservation ids, and scenarios cover batch atomicity and stale handles.

### `asset.removal-hold`

Owner: `packages/store/src/asset-removals.ts`; contract: [pictures.md §6.4.2](pictures.md#642-import-reservation-and-retention-ports-p1-and-p8). A project/asset pair is clear or held with its active holder tokens. `acquire` adds one holder; `release` removes only that holder, returning to clear after the last one. Unknown and repeated releases change nothing. A later hold cannot be released by an older callback. The pure step replaces an implicit refcount and released flag; the existing revision-conflict refusal for a new reference during removal is unchanged. Hold state is memory-only, and exhaustive samples plus overlap/isolation scenarios cover it.

### `ui.export.compile` and `ui.export.readiness`

Owner: `apps/desktop/src/app/export-dialog-model.ts`; `components/ExportDialog.tsx` interprets readiness, compile and download effects. Product contracts: [ui-modules.md §1](ui-modules.md#1-component-topology-v01-layout) and [exporter.md](exporter.md). Compile events are `start`, `reset`, `succeeded` and `failed`; phases are `idle`, `running` and `failed`. A failure carries its text and optional hook-request key. Recipe notices are separate from compile failures, and changing a choice can reset an old failure. A synchronous current-state guard blocks duplicate compiles and both Escape and Cancel while running, including before React renders the disabled button.

Readiness events are `check`, `ready` and `failed`; phases are `waiting`, `ready` and `failed`. Every check has an increasing request number, and only its matching answer can settle the waiting state. Opening the dialog or retrying a compile starts a new check and clears the old preview result. Late answers from older checks and completions after unmount cannot replace the visible result. The dialog exposes compile via `data-state` and readiness via `data-preview-state`. Neither table has terminal states or persisted fields; exports, recipes, hook overrides and compile-log bytes retain their formats. Exhaustive reducer tests are paired with held-promise browser regressions for dismissal, readiness retry and retryable compile failure.

### `ui.encoding.panel`

Owner: `apps/desktop/src/app/encoding-dialog-model.ts`; `components/EncodingDialog.tsx` owns one panel per file. Product contract: [project-format.md §3](project-format.md#3-document-files). Events are `loaded`, `unreadable`, `choose`, `action`, `ask`, `answered` and `close`. The panel moves from `loading` to `ready` or `unreadable`; `asking` holds a numbered advice request and the current encoding/action. A manual encoding or Leave/Convert choice returns to `ready`, invalidates that request and clears its note. Only a matching answer in `asking` can suggest an encoding; it does not change Leave/Convert. `closed` is terminal, and finish, cancel and unmount reject late answers.

Each file section exposes `data-state`; the existing previews, choices and advice messages are retained, with manual encoding selection available during advice. Tests cover current and stale answers, failures, subsequent requests and every exit. Panel bytes, request numbers and phases remain in memory; conversion decisions, original-byte backups and saved files do not change.

### `import.preview`

Owner: `apps/desktop/src/import-preview/phase.ts`; `ImportPreviewDialog.tsx` interprets reading and commit effects. Product contract: [import-preview.md §5](import-preview.md#5-the-commit-binderimporttree). Events are `progress`, `loaded`, `load-failed`, `commit`, `commit-failed`, `committed` and `cancel`. A source that needs reading starts `loading`; one with no load step starts `ready`. A failed read remains dismissible; a commit failure is a separate retryable phase with the choices retained. Only `committing` accepts a commit result, and it ignores repeat commit and cancel events. `closed` is terminal and carries whether this preview committed.

The dialog publishes `data-state` and an announced committing status. Request replacement settles the displaced preview once with `false`; the numbered request identity prevents its late completion from changing or closing the next dialog. An in-flight write still reports its success or failure to the workspace status line after replacement, so a completed project mutation is not silent. Only the existing command bus writes the imported project and undo step. No phase, request id or new file shape is persisted. Exhaustive reducer samples and browser tests cover rejection, retry, Escape and replacement while old custom and binder commits settle.

### `folder.save`

Owner: `apps/desktop/src/app/folder-save-model.ts`; `components/use-folder-save.ts` interprets folder picking, saves, comparisons and attachment. Product contract: [project-format.md §4](project-format.md#4-write-path-atomicity--crash-safety). Events are `pick`, `save`, `ask`, `saved`, `fail` and `cancel`. `picking` ignores a second pick; `saving` ignores pick, save and cancel. `asking` holds one discriminated question: an overwrite offer with the original snapshot identity or a non-empty folder name. Answering or choosing another folder consumes that question before effects run. Failure returns to `idle` and reports the existing error; success becomes `saved` and permits another gesture. No state is terminal.

The owner updates the reducer's current state synchronously before starting an effect, so two gestures in one React batch cannot start two pickers. Only `saving` announces **Saving to the folder…** on the existing status line; a hidden `data-testid="folder-save"` marker beside the browser-save indicator publishes every `data-state` without crowding its toolbar. Stored folder handles, digests, snapshots and files retain their previous shapes; the store write protocol is unchanged. The exhaustive test checks the table; the browser regression holds the real picker and manifest write separately to test the in-flight windows without sleeps.

### `modern.menu`

Owner: `apps/desktop/src/components/shell/modern/menu-model.ts`, interpreted by `useMenuPhase` for More, New and the narrow Views menu. Product contract: [modern-interface.md §8.5](modern-interface.md#85-the-binder-tab-bar-and-sidebar). Events are `open`, `toggle`, `close` and animation completion (`closed`). Each explicit opening increments an in-memory generation; a completion carries that generation and cannot finish a newer closing menu. Repeated dismissals while closing are ignored. Toggle during closing reopens immediately.

`GlassPopover` still owns animation cancellation, inertness and focus return. More and New keep a fresh popover key on reopening; Views retains its popover. The menu root publishes `data-state="open|closing"` while mounted and unmounts when closed. There is no persistence, trace row, visual or motion change. Exhaustive model tests and a StrictMode hook/popover harness cover stale completions, interrupted animations, timer cleanup and focus return.

### `modern.sidebar`

Owner: `apps/desktop/src/components/shell/modern/sidebar-model.ts`; product contract: [modern-interface.md §8.5](modern-interface.md#85-the-binder-tab-bar-and-sidebar). `sidebarReducer` accepts hover intent/elapsed, pointer enter/leave, close elapsed, press, external open, pin, Escape and scene-chosen events. `closed` carries pending hover intent; `closing` retains whether hover or press opened the sidebar. A close elapsed event carries live pointer/focus facts and either closes or restores the opening intent. Reentry cancels closing, a press takes over a hover-open, and pinning rejects delayed closes, Escape and scene-chosen dismissal.

Timers are effects in `BinderSidebarEffects` (`binder-sidebar.tsx`), not clocks in the reducer. Changing phase, or the wide rail stopping being drawn, cancels them. Since #698 the machine's state and the small values beside it (the opener, the **Goals and sprint** disclosure, the focus requests, the agent log shown last) live in `sidebar-store.ts`, above the components, because the shared tree's `nav` wears them; a change made while the tree renders is applied at once and notified on the microtask. The effects component retains the existing focus handoffs and editor-ready polling (the latter belongs to the editor-session batch). The nav's `data-state="open|closed"` remains compatible with existing readers; its sidebar publishes `data-panel-state` with the full phase. Pin persistence remains `caotang.modern.binderPinned`, with `true` or no key. There is no project/bundle format change or trace row. Exhaustive table tests cover every phase and event, including guarded close outcomes and stale elapsed events; browser specs cover focus, external requests and timing.

### `sprint.timer`

Owner: `packages/furniture/src/sprint.ts`; product context: [goals-progress.md §9, item 4](goals-progress.md#9-history-metrics-and-goal-kinds). Events are `start`, `pause`, `resume`, `tick`, `stop`, `setDuration` and `reset`. Timed events carry epoch milliseconds and a session word-total sample. The owner provides the clock; paused time and words typed during a pause do not count.

The existing `SprintState.status` and `transitionSprint` API remain unchanged. `sprintMachine` adapts `status` to `kind` without adding a field to an existing sprint object, preserving identity for ignored events. `sprintTable` describes the reducer's stored status, not `sprintView`'s time-derived status: a running sprint can read as finished between ticks without a transition. A late pause or tick can finish the sprint, so those rows list both outcomes. `finished` accepts `reset` and is not terminal; the table has no final states. There is no persisted sprint record, migration, trace row or new UI state. The existing sprint scenarios remain unchanged, with a separate exhaustive table suite.

### `ui.modal-stack`

Owner: `apps/desktop/src/components/modal-stack.ts`, interpreted by `components/modal.tsx`. Product contracts: [ui-modules.md §0.4](ui-modules.md#04-modal-ownership-and-focus) and [modern-interface.md §8.3](modern-interface.md#83-morph). `empty` and `open` carry an ordered list of surface IDs and priorities. `open` inserts once, preserving arrival order within each priority; `close` removes exactly its ID, including a covered surface that unmounts. Unknown closes and duplicate opens preserve identity. There are no terminal states.

The same store holds workspace delete, leave, compile, sweep and Settings payloads and feature/import request slots. Folder-save owns its questions as before. Native elements, openers and last-focused controls are effect-side bindings, not reducer data. One observer includes remaining native dialogs and DOM removals. State/depth, top/covered and Modern notice covered/visible are published in the DOM. Exhaustive model checks and browser tests cover arrival, priority, Escape, focus return and covered notice updates. No project, bundle, settings, stored-record or Glass 2 token changes.

### `task.status`

Owner: `apps/desktop/src/app/task-store.ts` exports `taskStatusTable`; `task-queue.ts` interprets it. Product contract: [agent-harness.md §2, Background runs](agent-harness.md#2-interaction-loop). Events are `pump`, `agent-ready`, `cancel`, `cancel-recovered`, `close`, `reload`, `resume`, `ready`, `fail`, `settle`, `apply` and `complete`.

The runtime adds `starting` while waiting for setup and `cancelling` while a run stops. Cancellation during startup is retained, and a later close cannot overwrite it: `settle` leads from `cancelling` to `cancelled`; a review already published may instead complete or leave a mixed task ready. A closing active run may be `interrupted`; cancelling it still goes through `cancelling`. An inactive recovered recurring entry uses `cancel-recovered` to persist `cancelled` directly, so withdrawing its allowance cannot leave a resumable entry blocking future due offers. If a resumed task cannot start its agent, its pending items fail, but previously staged drafts still settle from `starting` into reviewable `ready`; a task with no drafts settles into `failed`. `failed`, `cancelled`, `applied` and `completed` are terminal. Scenario tests own the async cancel/close ordering; the table alone is not evidence that an awaited operation honors cancellation.

Saved statuses remain `queued`, `running`, `ready`, `failed`, `cancelled`, `interrupted`, `applied` and `completed`. `starting` and `cancelling` exist only in memory, and the snapshot keeps the stored status alongside its runtime phase. Neither phase is written to a task record or accepted by the persisted-status reader. No record migration is needed.

### `agent.controller`

Owner: `apps/desktop/src/app/agent-state.ts`, interpreted by the agent controller (`agent-base.ts` steps it); contract: [agent-harness.md §8](agent-harness.md#8-streaming--ui-integration). The foreground has eight named states: idle, starting, running, parked-on-card, approving, parked-on-offer, stopping and detached. Only a card state owns a parked decision and only an offer state owns a background choice. An approval retains its original decision until its awaited save/listing settles; stale owners cannot re-park or clear a newer turn. Queue and note events update their sub-state without changing the foreground phase. Interrupted-run reads remain latest-wins. A detached state retains the foreground resources needed for re-attachment but owns no parked choice. There is no final state because the controller can attach again. Every transition is in memory, exposed by the snapshot/panel and the trace sink; no saved format changes.

### `agent.goal`

Owner: `apps/desktop/src/app/agent-goal-state.ts`, interpreted by `agent-goals.ts`; contract: [agent-harness.md §7.2](agent-harness.md#72-goal-runs). The controller's durable-goal action: a start or a resume is `preparing` (Stop aborts it), then `running` with the one meter and write scope its iterations share, then `settling` while the goal records are read again; a discard is `discarding`. Every state but idle keeps the panel busy, so no other turn starts beside a goal. Memory only; the goal records in the runtime store are unchanged.

### `recurring.run`

Owner: `apps/desktop/src/app/recurring-state.ts`, interpreted by `recurring-tasks.ts`; contract: [agent-harness.md §12](agent-harness.md#12-recurring-tasks). Idle accepts a task only once; running owns execution, recording owns its history write, and only that task can finish either state. Controller admission is synchronous before the run is published. Offer evaluation is independent of an awaited scan. Saved task definitions and history statuses are unchanged.

### `turn.marker`

Owner: `packages/harness/src/agent/turn-marker.ts`, stored once by the harness session. Live becomes restored or rewound; restored may be replaced by a later whole/partial restore or become rewound; rewind wins over any later restore while retaining earlier restoration metadata. RecentTurn and the panel TurnView are projections of that one state, not separately updated marker stores. The state and its out-of-turn trace rows are memory only.

### `mcp.health`

`mcp.health` owns the in-memory configured, connecting, failed, connected and healthy states (extensibility.md §3.2–§3.4). Connect starts before credentials resolve. Listed and approve events separate a successful connection from a reviewed tool list; fail carries a typed reason beside corrective prose. Disconnect, disable and credential/address edits reset the state and invalidate in-flight work with the existing generation fence. Retry clears the old failure. Settings publishes the same state as `data-state` and the failure code as `data-reason`; nothing new is persisted.

### `turn.phase`

Owner: `packages/harness/src/agent/turn-machine.ts`, interpreted by `packages/harness/src/agent/loop/events.ts`; contract: [agent-harness.md §§2, 8](agent-harness.md#2-interaction-loop). An event names the requested phase. The table admits planning, approval, execution and retry boundaries, including repeated active phases, and refuses any exit from `done`, `failed` or `cancelled` or a return to `started`. The owner throws on an illegal move rather than publishing it. A successful turn publishes its report before `done`; failed and cancelled turns retain their existing phase-before-report ordering.

### `card.status`

Owner: `packages/harness/src/agent/cards/status.ts`, interpreted by `packages/harness/src/agent/loop/status-cards.ts`; contract: [agent-harness.md §8](agent-harness.md#8-streaming--ui-integration). An event names the requested status. The existing `StatusCard.status`, timestamps, progress and uncertainty fields remain unchanged. A first snapshot may already be running; a step refused before execution appears as a running card that transitions to failed. Subsequent moves obey the table. A rejected move is traced as the requested event with the original state as its target and then throws. Cleanup requests cancellation only for cards that can still be cancelled, rather than silently trying to change finished cards.

A read stopped before any progress card exists ends as stopped without a card transition. If progress already created its running card, Stop ends that card as well. An absent optional progress card is not an illegal lifecycle move.

### `card.decision`

Owner: `packages/harness/src/agent/card-decision.ts`, with redrafting, storage, policy and user interaction interpreted by `packages/harness/src/agent/loop/cards.ts`; contract: [agent-harness.md §§2, 8](agent-harness.md#2-interaction-loop). `shown` and `held` own the editable plan, revision, notices and edit/retry/stall counts. `hold` permanently makes that card manual. `retry` and `edit` enter named effect states; `redrafted` commits their result or keeps the last good card and advances the stall count. Five ineffective decisions refuse the card. Approval, cancellation and refusal are final. A cut-text approval remains explicit. The pure step owns no model call, approval grant or write.

The turn, status-card and decision owners emit `machine` trace records with the table ID, turn ID, source, event and target. All three are memory-only; no project, task or run-log event changes. Old trace/1 readers skip the additive kind and the new reader accepts old traces unchanged.

### `budget.meter`

Owner: `packages/harness/src/agent/budget.ts`; contract: [agent-harness.md §7.1](agent-harness.md#71-run-limits). Events are `pause`, `resume`, `stop` and `dispose`. Active and paused states own their timing, including nested pause depth. Stopped and disposed states retain that timing so the existing API still accounts active time, answers reservations and detects limits after disposal. Disposal cancels the current timer; a later pause or resume that actually toggles the clock can rearm it, as before. The first stop reason wins. Counters, reservations and timer effects stay with the meter. No state is final, and no budget state is persisted or traced separately.

### `goal.verifier`

Owner: `packages/harness/src/agent/goal-verification.ts`, interpreted by `goal/runner.ts`; contract: [agent-harness.md §7.2](agent-harness.md#72-goal-runs). A goal's independent verification is `idle`, a call in one of its saved phases (`prepared`, `reserved`, `settled`), or a `complete` or `unavailable` result. `prepare` starts a call after an iteration; `reserved`, `released` and `settled` are the call's admissions, each becoming the pending phase, and only a reserved call holds its reservation; `recover` settles a reservation an interruption left, its usage uncertain; `verdict` ends a call in a result and `unavailable` ends any state in one. An event the table does not allow leaves the state as it is. The checkpoint's `pendingVerification` and `verification` fields are this state, never both; no format changes and nothing is traced separately.

### `windows.window`

Owner: `packages/windows/src/lifecycle.ts`; product contract: [window-manager.md §9](window-manager.md#9-state-model-and-xstate). One window's lifecycle on the windowed desktop: `opening` (its body's lazy chunk is loading, carrying the state it will open in), `normal`, `maximised`, `snapped`, `minimised` and the final `closed`. Events are `loaded`, `minimise`, `restore` (carrying the state a minimised window returns to), `maximise`, `snap`, `move` and `close`. A close while opening wins, and the late `loaded` is ignored because `closed` is final. The layout of many windows (z-order, tabs, presets) is the pure reducer beside it, not a machine. There is no project-format change or trace row; the layout is an app-level view preference. Exhaustive table tests cover every state and event.
