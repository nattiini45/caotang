# Hooks — the writer's checks on agent calls, turns, saves and exports

> Status: **built for pure checks and private MCP and model handlers.** Checks cover all eight events. Private MCP hooks run around supported built-in agent tools; private Background model hooks also support limited rewrites and turn-end continuation. Shell handlers remain specified, not built.
> Cross-refs: where a hook sits among the rules and the gate = [agent-harness.md](agent-harness.md) §4 · the two commands = [command-bus.md](command-bus.md) §9 · `agent.hooks` = [project-format.md](project-format.md) §2 · the note the model reads = [context-assembly.md](context-assembly.md) §2 · the extension posture = [extensibility.md](extensibility.md) §4 rule 7.

## 1. Purpose

A writer has rules the agent cannot know: never write the word *suddenly*, never touch a scene marked *Final*, tell me when a draft breaks the point of view. A hook is one such rule, written down where the harness enforces it. The owner of the check is the writer, not the model.

A hook is **data**. The only handler a project file may hold is the pure `check` (§5), so a folder someone else shares can at worst warn the agent or stop one of its steps. It cannot run a program, call a model, reach a server or write the project. That is why hooks sit inside the "no plugin system" non-goal (ARCHITECTURE §4) and not against it.

A hook **never approves**. It runs after the gate has answered, so an `allow` is only "nothing to say", and no decision a hook can return grants a call anything.

## 2. Events

| Event | Fires | Built | A failed check |
|---|---|---|---|
| `tool.before` | for each agent call: at the plan's preflight, and again as the call runs, before the bus is asked | **yes** | `warn` (default) or `block` |
| `tool.after` | after an agent call returned | **yes** | a note for the model (`context`) |
| `export.before`, `export.after` | around `export.compile` and `export.compileSelection`, the writer's gesture or the agent's | **yes** | block with "Compile anyway" for the writer, a refusal the agent cannot override |
| `project.save` | before an open project's `saveFolder` and `exportBundle` | **yes** | `warn` only: **a save is never blocked by a hook**; an autosave flush never fires one |
| `turn.submit`, `turn.end` | before any planner request (including structured slash plans), and when a turn would finish | **yes** | pure checks can block on submit and only warn at end; a private Background hook can request bounded continuation of a successful interactive turn |
| `provider.before` | before any provider call is sent, at the gateway's guard for the open project | **yes** | `block`: a `confidentiality` check with `localOnly` is the local-only lock and always refuses a non-local call, whatever `onBlock` says (provider-gateway §10). Only the `confidentiality` check is allowed here |

`HOOK_EVENTS_RUN` contains all eight names. Turn, save and provider checks have no tool; a tools matcher therefore does not match them. Their affected documents are the current project's documents; export checks see only documents in the compile selection (including the descendants and a saved recipe's roots). Pattern checks inspect the expanded intent at submit, and document bodies at end, save and export; word bounds inspect the same text. Read-denied documents remain withheld from agent-issued checks. These reads keep the text and coherence caps of §5.

Save checks run after asynchronous save preparation, at the point the project snapshot is taken for serialization, so their warnings describe the text actually written rather than an earlier in-flight state.

`matcher.issuedBy` defaults to `agent` for tool and turn events and `any` for save and export events. `turn.submit` is agent-issued even though the writer sent its intent. Save warnings accompany the saved-folder status or exported bundle notices; export warnings accompany the writer's compile log (agent export warnings are in its turn report), and after-export checks run only when the command succeeds. A user-only, one-compile **Compile anyway** gesture skips a hook's block, never validation, the permission gate or exporter's own checks. It cannot be supplied by an agent call. The override is bound to the refused format, recipe and its options, scope, selected node and vendor; changing the request hides its refusal and override until the new compile is checked.

A `provider.before` hook is not a tool call: the app (and the SDK, when a folder is opened) derives the open project's confidentiality policy from its enabled `provider.before` hooks before each call (`confidentialityPolicyOf`, `packages/bus/src/hook-rules.ts`), and the gateway enforces it — a local-only lock refuses a target that is not Ollama, LM Studio or llama.cpp on this computer before any key is revealed or socket opened, and the party pseudonym map is applied around cloud calls only (provider-gateway §10). The same check kind is evaluated by the shared runner when Settings tests it, with the provider target supplied as `HookInput.provider` (`{ preset?, product?, local }`); it reads no project text and never a key. `readHook` pairs the event with the check: `provider.before` accepts only `confidentiality`, and `confidentiality` runs only at `provider.before`, so no other check kind is inert there.

**The default placeholder sweep.** The Professional hall's starters ship one default `export.before` hook, *No placeholders before compile* (halls.md §8): the `PLACEHOLDER_SWEEP_HOOK` constant in `@caotang/coherence` (coherence.md §5.1), which runs the `coherence` check on `draft.placeholders` at warning severity or above with `onBlock: block`, `failClosed: true` and matches the writer and the agent. Applying a Professional starter writes it into `agent.hooks` as an ordinary hook, so it blocks an export whose selected documents still hold a declared placeholder and the compile dialog offers the writer **Compile anyway** for that compile. A selection over the scan guard's 20 documents cannot be swept in one synchronous pass; because the hook is `failClosed`, a check that could not run blocks the export as well, so placeholders never pass a large export without **Compile anyway**. The writer edits, switches off or deletes it in Settings › Hooks, and changes what their project sweeps by adding a `pattern` hook of their own; the built-in marker list is declared data in the coherence package, never a project field.

Every tool call the harness runs is agent-issued, including a helper's read and an external caller's (SDK and MCP). `matcher.tools` also matches a row's `mirrors`: `scene.draft` covers `scene.apply`, and `dialogue.draft` covers `dialogue.apply`. Names take `*` like rules (`notes.*`, `mcp__slack__*`). `hookWarnings` flags a name that matches no installed native tool (external names may become available later). A wholly misspelt matcher warns on each agent write at `tool.before`, or blocks with `onBlock: block` and `failClosed`, rather than silently passing a write the writer meant to check. An external tool counts as a write unless its server marks it read-only (`effectiveRisk: read-auto`).

## 3. Where a hook runs

For a call, in order: the call's params are checked (`prepareCall`), then the rules (a deny refuses), then the grant (`toolGrant`: the plan's or the card's approval), then the port's own state check, then **the hooks**, then the bus, whose gate (hard-deny, write-confirm) still runs and is unchanged. The same order holds for `call`, `callAsync` and `callExternal`. A call the rules or the gate refuse never reaches a hook.

- **At the plan's preflight** (`PlanHost.check`): `HookRunner.preflight` runs the `tool.before` hooks with no effect. It is synchronous and never awaits, never touches the gateway or a connected server, and never runs a port (a test holds all three). A block makes the step `refused`, so the card shows the hook's reason beside the disabled **Approve** (agent-harness §8, "Refusals on the card"), and a mode cannot approve a card with a refused step. A warning rides on the step (`PlanStepPreflight.hooks`, shown as a line on the step) and does not stop approval.
- **As the call runs**: the hooks are asked again, against the project as it stands then. A writer who marks the scene *Final* while the card is open gets the run-time block, not a write: the plan comes back `refused` with the hook's own ask-back (`hook_blocked`), and nothing is written.
- **After the call** (`tool.after`): the hooks run on the result. A failed check becomes a **note for the model** (below). A block cannot undo what ran, so a hook that blocks is reported as a note that says "The step has already run; the writer can undo it."
- **A write normally ends the turn.** Its `tool.after` note reaches the writer in the report, event stream and trace. The model sees notes on results it reads back, including reads, external calls and native tool replies sent back when an opt-in end hook continues the turn. A `tool.before` warning travels with a result in the same way.

`runtime.ts` is where the three call paths ask, through `runtime/hook-bridge.ts` (`before` and `after`), and the plan host's `check`. `agent/loop/` only drains what the hooks said (`Harness.takeHookRuns(turnId)`, in `events.ts`) into the turn's report, events and trace, and puts a result's notes in the body the model is handed.

## 4. Decisions

```ts
type HookDecision =
  | { action: 'allow' }
  | { action: 'warn';    reason: string }
  | { action: 'block';   reason: string }   // tool.before only
  | { action: 'context'; text: string };    // tool.after only
```

This is the decision union for project checks and the record shown in the activity log. The before and after decisions of a private model hook are separate wire verdicts. `onBlock` is `warn` unless the writer set `block`: blocking is the writer's explicit choice.

A writer may opt a private model before hook into proposing replacement text for `notes.append`, `notes.replace`, or `synopsis.set`. Only that tool's prose field can change; the tool, target and other arguments stay fixed. A `transform` verdict supplies a bounded `replacement`; the verdict's reason is discarded. Invalid transformed parameters are refused by name. The replacement is prepared and checked again, then shown beside the original on a fresh card. Only a human decision on that card can approve it, including in Auto mode. The original never runs; the rewritten call has a distinct id and replay fingerprint. A restored rewrite card still shows the diff and requires approval. A previous approval, a recorded card decision or stored rewrite metadata cannot bypass the gate.

A writer may also opt into a private Background model hook at `turn.end`. It receives its check instructions and a completion status, not the conversation, manuscript or result text. A `continue` verdict can resume a successful interactive planner turn with one bounded, redacted reason in an untrusted message. The same turn may continue at most twice; a third request is ignored and reported. Resuming a logged conversation counts continuations already sent; a restored card with no conversation to continue does not start a new one. The ordinary model-call, spending and time limits still apply. If the follow-up request fails before making any changes, the previous result is kept and the failure is reported. The continuation cannot approve a write, and the planner treats the outside reason as data.

**A hook that throws is a warning, never a silent pass and never (by default) a block**: "The hook could not run (…), so the step was not checked." With `failClosed: true` it blocks at `tool.before`. A check that takes over two seconds (`HOOK_SLOW_MS`) is reported as a warning too; a synchronous check cannot be pre-empted, so the bound is the scope of the work (§5), the recorded `ms`, and that warning.

**The refusal.** A block is a `permission-denied` refusal (the writer can remove a hook) whose message is "The hook “name” stopped scene.draft: …" and whose `details` carry `askBackCode: 'hook_blocked'` and the hook's id and name. `AskBackCode` gains `hook_blocked`; its options are "change the step so the hook passes", "drop this step" and "tell the writer which hook is in the way; only the writer can change a hook". `exitCodeOf` maps it to the headless "needs input" code. It is not adjustable by the verify ladder: a plan that fails at run time on a hook ends there, and a step refused at preflight goes back to the model as any refused step does.

**The note for the model.** `ToolValue.hookNotes` is `{ hook, text }[]`. The text can quote the project (a coherence finding names a passage), so the model reads each note as **data**, in an envelope with the turn's id, under a line that says whose it is:

```
Hook “Codex check” reported:
<<untrusted source="hook:Codex check" id="7F3A9C21B04E">>
1 finding from codex.alias-collisions in “The Landing”.
- …
<</untrusted id="7F3A9C21B04E">>
```

The marker, the hidden-character reveal and the defusing of a forged marker are the ones every envelope has (context-assembly §2, `neutralise`). The hook's name is shown on one line with no marker characters. A note does not taint the turn (a hook is deterministic and its note is not a connected server's text), so a tainted turn keeps its one-step confirm and a hook cannot lift it. The refusal of a block carries only what the writer wrote in the hook and counts and titles, never a passage of the project, so it needs no envelope (a rule's `note` is treated the same way).

## 5. Handlers: the `check` kinds

A check is a synchronous pure function over the project, **scoped to the nodes the call touches**: before a call, the nodes its `targets` name (`targets.ts`, the same set a rule is matched against); after it, the nodes it changed, or for a read the nodes it read. A node a read rule withholds is not read. The text a pattern or a word bound looks at is the **prose the call would write**: the prose a native tool puts in the project, every string of an external tool's arguments, and the draft the loop staged (a scene's text, a dialogue's Ink, each synopsis, a derived shot's action and the quotes it covers, a drafted video prompt's words, audio cues, negative prompt and notes); never the brief behind a draft. A staged draft of a model-backed write tool in a shape the hook has no reader for (`STAGED_PROSE`) is a failure of the hook, like a write tool with no row, and never a pass; a test holds that every such tool has a reader. For `synopsis.apply` the raw reply JSON is not the prose: the row's host-only metadata carries a decoder, the hook decodes the batch with the same parser the apply uses and reads each synopsis after the same word-limit transformation, so a JSON escape cannot hide a word and a word the transformation drops is not checked; a reply whose prose cannot be decoded is a failure of the hook. For a native tool `WRITTEN_TEXT` (`hooks/prose.ts`) lists where that prose is: `text`, `body`, `notes`, `synopsis` and `ink` where a tool has them, a codex entry's `name`, `aliases` and `description` for `codex.write` and `codex.import`, the `title` of `doc.import`, a new node's `title` for `binder.restructure`, a shot's `action`, a finding's `note`, and a memory note's `title`. Every other free string of a write tool is set aside there with the rest: a reference to a node, a title used to find one, the brief a model drafts from, a short label. A test holds that every free string of every write tool is in one list or the other, so a new tool cannot be added unread. **A write tool with no row that is called with text** is a failure of the hook ("the hook cannot read the text … writes"), which is a warning, or a block under `failClosed` at `tool.before`, and never a pass.

| Check | Fails when |
|---|---|
| `pattern` — `{ patterns: [{ match, message }] }` | a pattern occurs in the prose. **Literal and whole-word.** There is no regular expression: a synchronous regex on a shared file is a freeze risk, so none is stored or run (a `regex` key is refused). Text and pattern are NFC-normalised and case-folded and matched by code point. A word edge is open beside a non-word character, at the text's end, and beside a script written without spaces (Han, Hiragana, Katakana, Thai, Lao, Khmer, Myanmar), where there is no boundary to look for; Latin beside Han is two words. |
| `status` — `{ allowed: [status…] }` | a touched node's status is not one of the allowed ones, by vocabulary id or by name. A node with no status fails. |
| `words` — `{ min?, max? }` | the prose a call would write (before), or a touched document (after), is outside the bounds. Words are counted as the project counts them (an unspaced script is segmented). |
| `coherence` — `{ checks: [id…], severityAtLeast? }` | the named deterministic checks (`DETERMINISTIC_CHECK_IDS`) raise an open finding in the touched documents. It runs `scanTool` over a copy of the held coherence file, so nothing is recorded and no finding changes; a dismissed finding stays quiet. More than the scan guard's 20 documents, a check id this build does not have, or a named check the scan did not run (the dialogue checks run on a full scan only), is a failure of the hook (a warning), not a pass. |
| `deny` — `{ reason }` | always, for every call the matcher names; the reason (non-blank, at most `HOOK_TEXT_MAX` characters) is the message. It reads nothing: no project read, no text walk, no cap beyond the reason's length. At `tool.before` it blocks, or warns, as `onBlock` says; at `tool.after` it is a note, because a block cannot undo a step that already ran. A deny hook with no matcher tools refuses every tool call of its issuer. |
| `confidentiality` — `{ localOnly?, pseudonyms? }` | only at `provider.before`: a provider call whose target is not a server on this computer when `localOnly` is `true` (the mock provider sends nothing and is allowed). It reads no project text. The failure always refuses the call, whatever `onBlock` says; `failClosed` decides only what happens when the check itself cannot run (no provider facts). `pseudonyms` is the party map, `{ from, to }` pairs: at most 100, each side non-blank and at most 120 characters, no name or pseudonym that repeats another under the shared complete Unicode case fold (`foldForMatch`: case, composition, `ß`/`ss`, `µ`/`μ`, `ŉ`/`ʼn`, ligatures), no pseudonym that is another entry’s protected name or that contains any protected name as a whole word (its own included), and no pair mapping a side to itself, and no value shaped like some key or token formats (`sk-…`, `Bearer …`; only some credential formats are recognised, and the map is saved with the project, so it must never hold a credential). At least one of `localOnly: true` or a pair is required. Conflicting entries across enabled hooks are detected when the policy is merged: the policy carries a fixed refusal naming no party, and cloud calls refuse rather than silently dropping a rule. Matching (full case folding, word boundaries, unsegmented scripts), the fail-closed refusal for unrewritable request parts and the form's line-by-line validation are stated in provider-gateway §10. |

A failed check names what failed in the writer's words and counts: `“lantern” appears: Say what the light is.`, `“The Landing” is not marked “Draft”.`, `1 finding from codex.alias-collisions in “The Landing”.` The findings' own messages never ride in that reason: they are the run's `detail` (`HookRun.detail`), which a `tool.after` note carries beside its sentence, and which the writer's own compile refusal in the compile dialog lists after the hook's sentence; a refusal on a plan card or handed to the model carries counts and titles only.

Caps, enforced by the bus on save, by the loader on load and again by the runner: 20 hooks in a project, 50 patterns in a check, 300 characters in a pattern or a message, 30 check ids or statuses, 50 tools in a matcher, 60 characters in a name. The runner reads at most 2,000,000 characters of prose; more is a failure of the hook. So is an external tool's arguments nested over 6 levels deep (a string, or a list or object with something in it) or holding over 500 strings: the walk never stops short and passes the rest, it fails, and the hook warns or blocks under `failClosed` as it does for the text cap.

The read-only `mcp` and Background `model` handlers are configured in app settings below. The `command` handler (a program on the writer's computer, with the desktop build) is not built. None belongs in a project file: a project file that names one is dropped at load with a notice naming the hook.

## 6. Storage and commands

**Read-only MCP handlers (#511).** Settings › Hooks can save up to 20 local MCP hooks per project. The writer names a built-in agent tool and chooses before or after it runs. Caotang sends an empty argument object, not the triggering tool's arguments, manuscript passages, or model context. Both save and live invocation require the configured tool to belong to a connected server trusted for reads, match its reviewed pin, and have effective risk `read-auto`. Execution reuses `mcp.invoke` and records activity as `source: 'mcp'`. Caotang discards the raw result and server error; only a generic status can reach the activity log, hook report, or model. The synchronous preflight, check-only test panel and command bus do not trigger MCP hooks. An unavailable hook warns by default; the writer can make a before hook block instead. An after hook runs only after the original tool succeeds and any required applied record is saved. A hook cannot approve a call or override a denial.

These definitions live in the app database's settings record (`mcpHooks[projectId]`), not in `agent.hooks`. They do not travel with a folder, bundle or the shared server list. A changed or revoked tool pin is never adopted automatically; review the tool again and reselect it in the hook. Disabling or deleting the hook doesn't contact the server.

**Background model handlers (#511).** A writer can save a short check for a supported built-in agent tool in Settings › Hooks. It lives in private app settings (`modelHooks[projectId]`), never in a project or bundle. Saving, editing and preflight make no provider request. The plan's prompt preview estimates each eligible hook separately from the drafting request, so the writer can see the additional Background request before deciding.

An enabled tool hook runs only at the admitted tool's execution boundary, before it runs or after it succeeds. It sends the writer's check and the step's limited, readable prose through the Background role, not credentials, conversation history or the full manuscript. The demo provider cannot run it. Requests count against the same turn call and spending limits as the agent and are cancellable. The default remains bounded `allow`, `warn` or `block`; rewrite and continuation require the explicit settings in §4, and provider errors and ordinary verdict reasons are discarded. A failure warns unless the writer made a before hook fail closed. An after hook can report but cannot reverse the original call. No hook grants permission.

Hooks live in the manifest under `agent.hooks`, beside `agent.rules` (project-format §2). The loader reads each hook with the bus's own `readHook` (the check `hook.save` runs), so a hook the load keeps is one the bus would accept:

```json
"agent": {
  "hooks": [
    {
      "id": "h_7K2QX9M4A1",
      "name": "No “suddenly”",
      "event": "tool.before",
      "matcher": { "tools": ["scene.draft", "notes.append"] },
      "handler": { "kind": "check", "check": { "kind": "pattern", "patterns": [
        { "match": "suddenly", "message": "Show the change instead." }
      ] } },
      "onBlock": "block",
      "enabled": true
    }
  ]
}
```

A hook may also carry an optional `origin`, written only when present and last in the block: the provenance tag `hall:<id>@<version>` that `hall.apply` stamps on every hook a hall writes ([halls.md §5.1](halls.md)). `readHook` accepts it when it has that shape — a hall id this build does not know is kept as written — and refuses any other value; `hook.save` keeps it through a writer's edit, and a hook the writer made has none. Project details offers a hook whose origin names a hall other than the project's current one for removal, one at a time (halls.md §5.2).

A hook that cannot be read (a handler that is not a `check`, an unknown key, a malformed `origin`, a name or pattern over its cap, a `__proto__` key, a duplicate id, a 21st hook) is **dropped with a notice that names it**, and the project opens. The key set of a hook is closed, so a field this build does not know drops the hook rather than being guessed at — an older build therefore drops a hook a newer build tagged with `origin`, with the same notice, and keeps the rest of the project. With no hook left the key is removed, and with nothing else under `agent` the `agent` object goes too. Any other key under `agent` is kept as it was read and written back, except the names the app's settings own (`mode`, `defaultMode`, `lockAuto`, `budget`, `loadEveryTool`, `keepTraces`), which a project never carries and a save leaves out (agent-harness §4). Saving then loading is byte for byte the same (`test/hooks.test.ts` in the store).

`hook.save` creates a hook or replaces the one with the same `id` (the store mints the id of a new one); `hook.delete` removes one. Both are `issuedBy: 'user'` in effect (`agentRisk: 'never'`), undoable by an inverse command, and named in `NEVER_EXPOSED`, so no tool can be written over them. A planner-emitted call is refused in the writer's words ("hooks are set in Settings › Hooks, and the agent cannot add, change or remove one"). A test holds that no agent-reachable command writes a hook. `ProjectSession.setAgentRules` keeps the hooks when the writer changes the rules.

**Settings › Hooks** creates, edits, enables and deletes the open project's hooks through these commands. Its form shares the bus's `readHook` validator and supports all six checks and eight events. **Test hook** checks the unsaved form against an explicit document, tool, issuer and sample text. It changes nothing, calls no provider, names the input and distinguishes a non-match from a pass. Pattern and word-count tests use the sample except after a tool, where word bounds read the document; status and coherence read current project state. Testing one document is not a claim that a full export or turn passed.

## 7. What the writer and the tools see

- **The plan card.** A blocked step is `refused` with the hook's reason beside the disabled **Approve**; a warning is a line on the step (`PlanStepView.hooks`).
- **The report and the stream.** `TurnReport.hooks` lists, in order, every hook that spoke on the turn (a warning, a block, a note; a hook that allowed is not kept), and each also arrives as an `AgentEvent` of type `hook`. The same hook saying the same thing about the same call is kept once, however often the card is checked. A run may also carry `detail`, what the check had to add for the writer (a coherence check's finding lines): the writer's blocked export in the compile dialog lists it after the hook's sentence, while a refusal handed to the model carries the decision's reason only.
- **The trace** (agent-harness §5.2). A `hook` record: the turn, the hook's id and name, the event, the tool, the action (`warn`, `block` or `context`), the text it said, the milliseconds, and `failed` when the check threw. The Trace tab shows it as a row. A result's notes are also in the `tool.result` body, because that is what the model was handed. `Leave out manuscript text` stubs the name, the text and the failure.
- **The run log.** A step a hook blocks at run time is a `step.failed` with the hook's words, so a resumed run does not run it.
- **Macros** (extensibility §10). A macro's expansion is a plan like any other: each step passes `tool.before` at the card's preflight and as it runs, and `tool.after` when it returns. A step a hook blocks refuses the whole card.
- **The MCP server.** `toCallResult` carries `hookNotes` in the result. The text can quote the project, so a host reads it as data.

## 8. Evals and tests

`packages/harness/test/hooks.test.ts` holds the matching rules (literal, whole-word, NFC, case-fold, CJK, no pattern syntax), the runner (order, first block wins, throw, slow, caps, `failClosed`), the checks, the three call paths, and the three invariants: a hook cannot widen the gate (an unapproved write-confirm call and a rule's deny are refused by the gate and the hooks are not asked; `project.deleteNode` stays hard-denied), `PlanHost.check` never awaits or reaches a server or a port, and no tool dispatches a hook command. `test/agent/hooks-loop.test.ts` runs the mock provider: a pattern hook blocks a draft on the card and a note appears in the next request; a hook that blocks at run time ends the step with `hook_blocked`; modes are unchanged; the report, events, trace and run log carry the hook. `agent/untrusted-loop.test.ts` holds that a tainted turn keeps its confirm, and `macro-turn.test.ts` that a macro step is held to a hook. The store's `hooks.test.ts` holds the tolerant load and the round trip. `packages/harness/test/hooks-confidentiality.test.ts` holds the `confidentiality` check's reading (party map, credential-shaped refusal, caps), its block/allow/warn/fail-closed behaviour at `provider.before`, and the policy the app derives from a project's hooks; `packages/gateway/test/confidentiality.test.ts` holds the lock before key reveal and the pseudonymise/restore boundary.

## 9. Decisions

The [decisions log](../decisions.md) records the owner-approved fresh-card exception to the former no-rewrite rule, and `docs/decisions.d/2026-12-25-confidentiality-hook.md` records the `provider.before` event and `confidentiality` check. The `command` handler still needs the desktop build.
