/**
 * `execute()` — §3's pipeline, in the order §3 fixes it ([command-bus.md](docs/architecture/command-bus.md)).
 *
 * ```
 * validate → permission gate (§4) → apply → postconditions → undo-group registration (§5)
 *         → activity-log append (§8) → subscriber notification
 * ```
 *
 * Around those seven steps sit three of the bus's own. §6's `callId` lookup comes first, because a replay has already
 * been decided and returns the earlier result as-is. Resolution comes before `validate`, so an unimplemented name is
 * refused before a snapshot is read. §6's revision check sits between the gate and the apply: the last point at which a
 * refusal still has §3's "zero partial effects", reading the same snapshot `validate` read (the bus is synchronous, A2).
 *
 * A refusal before the apply reads no state, writes nothing, appends no row and registers nothing, and is not cached by
 * §6, so a later call may answer differently. After the apply the effect is in place, so every post-apply refusal leaves
 * the user able to get back: whatever was captured is registered, the log gets the row the effect owes, and the undo
 * group id rides in §7's `details` when there is one. Five refusals are post-apply — a thenable from the synchronous bus,
 * a throwing apply, a missing undo capture (§5), a missing report (§8) and a throwing subscriber — and a failed
 * postcondition is reported after registration and the row, never auto-undone (§7). Subscribers are not notified of a
 * dispatch whose postconditions failed. `idempotency.record` is called once, on `dispatch()`'s return: the cache
 * boundary is the effect boundary.
 *
 * Two entry points share one pipeline (extensibility §6): `execute()` refuses an apply that returns a promise, and a
 * command declared `asyncApply` before anything runs; `executeAsync()` awaits the apply. Both share `admit()` (before the
 * apply) and `finish()` (after it). An apply that refuses on purpose throws an {@link ApplyRefusal}, and the bus returns
 * the refusal it carries. A descriptor's `agentRiskOf` makes the gate read the risk of the call the command names, and
 * its `activitySource` fixes every row's source; neither can be set by a caller's params.
 *
 * The bus does not own project state (§1) and does not import `@caotang/store`, so `read` is a seam the caller closes
 * over its own state.
 */

import { err, ok, type CommandError, type PerOpFailure, type Result } from './result.js';
import type {
  Command,
  CommandApply,
  CommandDescriptor,
  CommandName,
  CommandRegistry,
  CommandStateFor,
  UndoPayload,
  ValidationSnapshot,
  ViewState,
} from './command.js';
import { COMMAND_REGISTRY, lookupIn, resolveIn, type ResolvedRegistration } from './registry.js';
import { checkPermission, type PermissionContext, type PermissionGrant } from './permission.js';
import {
  applyContext,
  createUndoScope,
  type SettledUndoScope,
  type UndoEntry,
  type UndoStore,
  type UndoTarget,
} from './undo.js';
import { isViewState } from './view.js';
import { isRecord } from './params.js';
import {
  createActivityScope,
  type ActivityAffected,
  type ActivityEntry,
  type ActivityLog,
  type ActivityReport,
  type ActivityScope,
  type ActivitySource,
} from './activity-log.js';
import type { IdempotencyCache } from './idempotency.js';

export interface BusContext<S = unknown> {
  /** what a `mutates: 'project'` apply mutates; the store-side caller narrows it */
  readonly state: S;
  /** what a `mutates: 'view'` apply mutates (§2: ephemeral, never persisted) */
  readonly view: ViewState;
  /**
   * The read seam. Called once for `validate` (the snapshot is reused by §6's conflict check) and a second time only when
   * the descriptor declares postconditions, after the apply.
   */
  readonly read: () => ValidationSnapshot;
  /** §4's flow facts: an approved plan, a confirm card, an inherited grant */
  readonly permission?: PermissionContext;
  readonly undo: UndoStore;
  readonly log: ActivityLog;
  /** §6's per-turn `callId` dedupe. Required, because §6's guarantee is unconditional. */
  readonly idempotency: IdempotencyCache;
  /** §3's seventh step. Required, so no bus silently drops it. */
  readonly notify: (outcome: ExecutionOutcome) => void;
}

export interface ExecutionOutcome {
  readonly commandId: string;
  readonly name: CommandName;
  /** the *normalized* params `validate` returned, not what the caller submitted */
  readonly params: unknown;
  /** whatever `apply` returned */
  readonly result: unknown;
  /** §4's answer, carried so a log row or a plan card can say how it was allowed */
  readonly grant: PermissionGrant;
  /** §5's group, when one was registered into */
  readonly undoGroupId?: string;
  /** §3's seventh step: the **same array** the log row carries, so the two cannot disagree. */
  readonly affected: readonly ActivityAffected[];
  /** the `describe` of each postcondition that ran and held */
  readonly postconditions: readonly string[];
}

/**
 * A refusal an apply raises on purpose, as opposed to a defect it throws by accident. Both entry points return the error
 * it carries unchanged; any other throw is a defect, reported as `internal`.
 */
export class ApplyRefusal extends Error {
  readonly error: CommandError;

  constructor(error: CommandError) {
    super(error.message);
    this.name = 'ApplyRefusal';
    this.error = error;
  }
}

/** What `admit()` hands the apply step: the registration, the normalized params, the grant and the state to apply to. */
interface Admitted<K extends CommandName> {
  readonly resolved: ResolvedRegistration<K>;
  readonly params: unknown;
  readonly grant: PermissionGrant;
  readonly target: CommandStateFor<K>;
  /** The source the command's rows carry: the descriptor's fixed source when it has one, else the caller's. */
  readonly rowSource: ActivitySource;
}

/** One dispatch past admission: the command, its bus, and the per-dispatch surfaces the apply is handed. */
interface DispatchFrame<K extends CommandName> extends Admitted<K> {
  readonly command: Command;
  readonly bus: BusContext<CommandStateFor<K>>;
  readonly scope: SettledUndoScope;
  readonly activity: ActivityScope;
  readonly undoTarget: UndoTarget;
}

/** Everything a caller needs in order to get back to where it was, in §7's `details`. */
function recoverable(command: Command, groupId: string | undefined): CommandError['details'] {
  return { commandId: command.id, ...(groupId === undefined ? {} : { undoGroupId: groupId }) };
}

/** The part of a row every row of a dispatch shares: the envelope's fields, the group and the source. */
function rowHead(command: Command, source: ActivitySource, groupId: string | undefined): Omit<ActivityEntry, 'affected' | 'summary'> {
  return {
    at: command.createdAt,
    command: command.name,
    issuedBy: command.issuedBy,
    turnId: command.turnId,
    callId: command.callId,
    undoGroupId: groupId,
    source,
  };
}

/**
 * The activity row for a post-apply refusal that left an effect in place (command-bus §8): the row the success path would
 * have written, with the apply's report if it made one and the bus's own words if it did not.
 */
function effectRow<K extends CommandName>(
  frame: DispatchFrame<K>,
  groupId: string | undefined,
  report: ActivityReport | undefined,
  digest: string,
): void {
  frame.bus.log.append({
    ...rowHead(frame.command, frame.rowSource, groupId),
    affected: report?.affected ?? [],
    summary: report?.summary ?? digest,
  });
}

/**
 * A capture that arrived after its dispatch settled (an apply that stashed the undo scope and captured from a timer).
 * The registration is closed, and a throw would reach no caller, so the capture is dropped and named in one `defect`
 * row per dispatch — the defect is the capture, not how many there were.
 */
function lateCaptureReporter(log: ActivityLog, command: Command, source: ActivitySource): (payload: UndoPayload) => void {
  let reported = false;
  return (payload) => {
    if (reported) return;
    reported = true;
    log.append({
      ...rowHead(command, source, undefined),
      affected: [],
      defect: 'late-undo-capture',
      summary: `the apply for "${command.name}" captured an undo payload of kind "${payload.kind}" after its dispatch settled; it was dropped, because this dispatch's undo registration is closed, and any further late capture for this dispatch is dropped the same way`,
    });
  };
}

/** Opens the per-dispatch surfaces, in the order the apply needs them. */
function openFrame<K extends CommandName>(
  command: Command,
  bus: BusContext<CommandStateFor<K>>,
  admitted: Admitted<K>,
): DispatchFrame<K> {
  return {
    ...admitted,
    command,
    bus,
    scope: createUndoScope(admitted.resolved.descriptor.undo, lateCaptureReporter(bus.log, command, admitted.rowSource)),
    activity: createActivityScope(command.name),
    undoTarget: bus.undo.targetFor(command, command.createdAt),
  };
}

/**
 * The one cast the pipeline needs: `CommandRegistry[K]` for an unresolved `K` is a union of registrations, and a union of
 * call signatures is not callable. The params came out of `validate`, and `resolveIn` proved the `apply` is there.
 */
function runApply<K extends CommandName>(frame: DispatchFrame<K>): unknown {
  const apply = frame.resolved.apply as CommandApply<unknown, unknown>;
  return apply(frame.target, frame.params, applyContext(frame.command, frame.scope, frame.activity));
}

/** The view-state wiring refusal: a project state here would be written to by a selection or a scroll offset. */
function notAViewState(name: CommandName): CommandError {
  return {
    code: 'internal',
    message: `"${name}" mutates view state and the bus was given something that is not a view state, so it was not applied and nothing was written.`,
    target: name,
    correctiveHint:
      "build the bus context with createViewState() from @caotang/bus and pass it as `view`; a project state here would be written to by a selection or a scroll offset",
  };
}

/**
 * Resolution, `validate`, the gate, the revision check and the view-state check: everything before an apply, and every
 * refusal that leaves zero partial effects.
 */
function admit<K extends CommandName>(
  command: Command,
  bus: BusContext<CommandStateFor<K>>,
  registry: CommandRegistry,
  source: ActivitySource,
): { readonly refused: Result<ExecutionOutcome, CommandError> } | { readonly admitted: Admitted<K> } {
  const resolved = resolveIn(registry, command.name);
  if (!resolved.ok) return { refused: resolved };
  const { descriptor } = resolved.value;

  // Hoisted, so §6's conflict check compares against the same read.
  const snapshot = bus.read();
  const validated = descriptor.validate(command.params, snapshot);
  if (!validated.ok) return { refused: validated };

  const risk = descriptor.agentRiskOf?.(validated.value) ?? descriptor.agentRisk;
  const granted = checkPermission({ agentRisk: risk }, command, bus.permission);
  if (!granted.ok) return { refused: granted };

  if (descriptor.guardsRevision !== undefined) {
    const conflict = revisionConflict(command, validated.value, snapshot);
    if (conflict !== undefined) return { refused: err(conflict) };
  }

  // §2's `mutates` is the only value that changes which state an apply receives, and the cast is guarded at runtime.
  let target: CommandStateFor<K> = bus.state;
  if (descriptor.mutates === 'view') {
    if (!isViewState(bus.view)) return { refused: err(notAViewState(command.name)) };
    target = bus.view as CommandStateFor<K>;
  }

  return {
    admitted: {
      // The name is `CommandName` here, and `K` is the one the caller's state type was written for; see `runApply`.
      resolved: resolved.value as unknown as ResolvedRegistration<K>,
      params: validated.value,
      grant: granted.value,
      target,
      rowSource: descriptor.activitySource ?? source,
    },
  };
}

/**
 * `execute()` — the synchronous bus (A2). An apply that returns a promise is refused, as §3 requires, and the
 * refusal says what to do instead. Use {@link executeAsync} for a command whose apply is asynchronous.
 */
export function execute<K extends CommandName>(
  command: Command,
  bus: BusContext<CommandStateFor<K>>,
  registry: CommandRegistry = COMMAND_REGISTRY,
  source: ActivitySource = 'native',
): Result<ExecutionOutcome, CommandError> {
  const replay = bus.idempotency.lookup(command);
  if (replay !== undefined) return replay;

  // Refused before admission: were it admitted, its apply would start (for `mcp.invoke`, reach the server) before the
  // promise it returns was seen.
  const declared = lookupIn(registry, command.name);
  if (declared.ok && declared.value.descriptor.asyncApply === true) return err(asyncApplyRefusal(command.name));

  const admission = admit(command, bus, registry, source);
  if ('refused' in admission) return admission.refused;

  const result = dispatch(openFrame(command, bus, admission.admitted));
  bus.idempotency.record(command, result);
  return result;
}

/**
 * `executeAsync()` — the same pipeline, awaiting an apply that returns a promise (extensibility §6). Everything before
 * the apply is decided synchronously, exactly as in {@link execute}. Concurrent copies of one turn-scoped call share the
 * first apply's promise.
 */
export async function executeAsync<K extends CommandName>(
  command: Command,
  bus: BusContext<CommandStateFor<K>>,
  registry: CommandRegistry = COMMAND_REGISTRY,
  source: ActivitySource = 'native',
): Promise<Result<ExecutionOutcome, CommandError>> {
  const replay = bus.idempotency.lookupAsync(command);
  if (replay !== undefined) return replay;

  const admission = admit(command, bus, registry, source);
  if ('refused' in admission) return admission.refused;

  const admitted = admission.admitted;
  return bus.idempotency.runAsync(command, () => dispatchAsync(openFrame(command, bus, admitted)));
}

/** §3's steps 3–7 for a synchronous apply. */
function dispatch<K extends CommandName>(frame: DispatchFrame<K>): Result<ExecutionOutcome, CommandError> {
  let applied: unknown;
  try {
    applied = runApply(frame);
  } catch (thrown) {
    return applyFailed(frame, thrown);
  }

  // A thenable is after the effect and outside A2, so the bus refuses loudly and registers whatever the apply managed to
  // capture. The dropped promise gets a rejection handler, because the refusal already says what went wrong.
  if (isThenable(applied)) {
    void Promise.resolve(applied).catch(() => undefined);
    const groupId = settleFailure(frame, `${frame.command.name} returned a promise after changing the project`, false);
    return err({
      code: 'internal',
      message: `the apply for "${frame.command.name}" returned a promise, and the command bus is synchronous, so the pipeline could not check its postconditions or finish the dispatch. ${groupId === undefined ? 'Nothing was written to the activity log.' : `Whatever it changed is registered for undo as ${groupId}, and the activity log has a row for it.`}`,
      target: frame.command.name,
      details: recoverable(frame.command, groupId),
      correctiveHint:
        'make the apply synchronous and await its own async boundary inside it (§3), or dispatch it through executeAsync — do not retry: the effect may already be half applied',
    });
  }

  return finish(frame, applied);
}

/** §3's steps 3–7 for an apply that may be asynchronous: the same steps, with the apply awaited. */
async function dispatchAsync<K extends CommandName>(frame: DispatchFrame<K>): Promise<Result<ExecutionOutcome, CommandError>> {
  let applied: unknown;
  try {
    applied = await runApply(frame);
  } catch (thrown) {
    return applyFailed(frame, thrown);
  }
  return finish(frame, applied);
}

/**
 * The refusal for an asynchronous command dispatched through the synchronous bus. It is returned before any work, so
 * nothing was validated, approved, applied or written, and there is no row or undo entry to name.
 */
function asyncApplyRefusal(name: CommandName): CommandError {
  return {
    code: 'internal',
    message: `"${name}" has an asynchronous apply, which execute() cannot await, so it was refused before anything ran. Its call must go through executeAsync, which awaits the apply. Nothing was validated, approved, applied or written.`,
    target: name,
    correctiveHint: `dispatch "${name}" through executeAsync(), which awaits its apply; do not retry it through execute()`,
  };
}

/**
 * Closes the apply window after an apply that did not finish, registers whatever it captured, and writes the row the
 * effect owes: when a group was registered, or — with `rowForReport` — when the apply reported an attempt. The window is
 * closed before the registration, because `bus.undo` is caller-supplied and a registration that threw would otherwise
 * escape with the scope still open.
 */
function settleFailure<K extends CommandName>(frame: DispatchFrame<K>, digest: string, rowForReport: boolean): string | undefined {
  const payload = frame.scope.captured();
  frame.scope.settle();
  const groupId = registerIfCaptured(frame, payload);
  const report = frame.activity.reported();
  if (groupId !== undefined || (rowForReport && report !== undefined)) effectRow(frame, groupId, report, digest);
  return groupId;
}

/**
 * An apply that threw. A refusal it raised on purpose is the refusal it carries; any other throw is a defect, reported as
 * `internal`. Either way the capture is registered and named, so the refusal never hides a change the user cannot undo.
 */
function applyFailed<K extends CommandName>(frame: DispatchFrame<K>, thrown: unknown): Result<ExecutionOutcome, CommandError> {
  const { command } = frame;
  if (thrown instanceof ApplyRefusal) {
    const groupId = settleFailure(frame, `${command.name} was refused after it reported an attempt`, true);
    const details = thrown.error.details ?? {};
    return err({ ...thrown.error, details: { ...details, ...recoverable(command, groupId) } });
  }
  const groupId = settleFailure(frame, `${command.name} threw after changing the project`, false);
  return err({
    code: 'internal',
    message: `the apply for "${command.name}" threw: ${thrown instanceof Error ? thrown.message : String(thrown)}. ${groupId === undefined ? 'Nothing was written to the activity log.' : `Whatever it changed before throwing is registered for undo as ${groupId}, and the activity log has a row for it.`}`,
    target: command.name,
    details: recoverable(command, groupId),
    correctiveHint:
      'this is a defect in the apply, not a refusal the bus made — inspect the store before retrying, because the command may already have written part of its effect',
  });
}

/**
 * §3's steps 4–7, after an apply has returned a value. The same code for both entry points, so a command's
 * postconditions, undo registration, row and notification cannot differ between them.
 */
function finish<K extends CommandName>(frame: DispatchFrame<K>, applied: unknown): Result<ExecutionOutcome, CommandError> {
  const { command, bus, undoTarget, rowSource: source } = frame;
  const descriptor = frame.resolved.descriptor as CommandDescriptor<unknown>;
  const payload = frame.scope.captured();
  // The apply window is closed: a later capture belongs to no dispatch and is reported rather than registered.
  frame.scope.settle();

  // Step 4 — postconditions (§2), straight after apply; the verdict is reported after steps 5 and 6.
  const postconditions = descriptor.postconditions ?? [];
  const failedPostconditions =
    postconditions.length === 0
      ? []
      : postconditions.filter((check) => !check.assert(bus.read())).map((check) => check.describe);

  // Step 5 — undo-group registration (§5). The view clause wins over `undo`: a view command is never persisted.
  let groupId: string | undefined;
  if (descriptor.mutates !== 'view' && descriptor.undo !== 'none') {
    const refusal = registrationRefusal(command.name, descriptor.undo, payload);
    if (refusal !== undefined) {
      effectRow(frame, undefined, frame.activity.reported(), `${command.name} changed the project without registering an undo`);
      // A replayed refusal names the group it was replaying into, because that group exists.
      return err({ ...refusal, details: recoverable(command, undoTarget.replay ? undoTarget.id : undefined) });
    }
    groupId = bus.undo.register(undoTarget, entryFor(command, payload!));
  } else if (undoTarget.replay) {
    // A replayed command that registers nothing still belongs to the group being undone.
    groupId = undoTarget.id;
  }

  // Step 6's precondition: §8's `summary` and `affected` are required and the bus can fill neither. Checked after step 5,
  // so the refusal does not strand an effect nothing can reverse.
  const report = activityReportOf(frame, groupId);
  if (!report.ok) return report;

  // Step 6 — activity-log append (§8): the same `affected` array the outcome carries.
  bus.log.append({
    ...rowHead(command, source, groupId),
    affected: report.value.affected,
    summary: report.value.summary,
    ...(report.value.summaryRef === undefined ? {} : { summaryRef: report.value.summaryRef }),
  });

  if (failedPostconditions.length > 0) return postconditionFailure(command, groupId, failedPostconditions);

  const outcome: ExecutionOutcome = {
    commandId: command.id,
    name: command.name,
    params: frame.params,
    result: applied,
    grant: frame.grant,
    undoGroupId: groupId,
    affected: report.value.affected,
    postconditions: postconditions.map((check) => check.describe),
  };

  // Step 7 — subscriber notification. A subscriber that throws is reported as `internal`, carrying the group that
  // reverses the command: swallowing it hides a stale render, and rethrowing invites a retry of a committed command.
  try {
    bus.notify(outcome);
  } catch (thrown) {
    return err({
      code: 'internal',
      message: `"${command.name}" ran, was registered for undo and was written to the activity log, but a subscriber threw while being notified: ${thrown instanceof Error ? thrown.message : String(thrown)}. Do not retry it — the effect is already committed and the undo group named below reverses it.`,
      target: command.name,
      details: recoverable(command, groupId),
      correctiveHint:
        'a subscriber must re-render from the store and must not throw (§3); the command is committed, so retrying it would apply the effect twice',
    });
  }

  return ok(outcome);
}

/** The apply's report, or the refusal for a dispatch that made none — with the row that records its effect anyway. */
function activityReportOf<K extends CommandName>(frame: DispatchFrame<K>, groupId: string | undefined): Result<ActivityReport, CommandError> {
  const report = frame.activity.reported();
  if (report !== undefined) return ok(report);
  const name = frame.command.name;
  effectRow(frame, groupId, undefined, `${name} changed the project and did not report what it changed`);
  return err({
    code: 'internal',
    message: `the apply for "${name}" ran and changed something, but it did not report what it changed, so the activity log's row for it has no affected list and says nothing was reported. ${groupId === undefined ? 'Nothing was registered for undo.' : `Whatever it changed is registered for undo as ${groupId}.`}`,
    target: name,
    details: recoverable(frame.command, groupId),
    correctiveHint:
      "this is a defect in the apply, not a refusal the bus made — call context.report({ affected, summary }) once, after the undo capture, or §8's digest and affected list are missing from the log",
  });
}

/** Step 4's verdict, reported after the group and the row (§7: never auto-undone, so it stays reversible). */
function postconditionFailure(command: Command, groupId: string | undefined, failed: readonly string[]): Result<never, CommandError> {
  const failure: PerOpFailure = {
    target: failed[0]!,
    code: 'postcondition',
    message: `"${command.name}" ran and left its effect in place, but ${failed.length} of its postconditions did not hold: ${failed.join('; ')}. The undo group is registered and intact, so this is reversible.`,
    correctiveHint:
      'do not retry the same command blindly — undo the group first, or report the failed postcondition to the user as a structured failure',
  };
  return err({
    code: 'postcondition',
    message: failure.message,
    target: command.name,
    details: { ...recoverable(command, groupId), failures: [failure] },
    correctiveHint: failure.correctiveHint,
  });
}

/**
 * §6's optimistic concurrency: a document write carrying `expectedRevision` is refused as `revision-conflict` when the
 * document has moved on (`revision-conflict` is §7's `conflict` category refined; docs/decisions.md). The counter only
 * rises — an undo writes the earlier body back as a write of its own — so a match is the revision the plan was made
 * against. A guarded command whose params cannot be judged is `internal`, never a pass, and the numbers ride in `details`.
 */
function revisionConflict(
  command: Command,
  params: unknown,
  snapshot: ValidationSnapshot,
): CommandError | undefined {
  if (!isRecord(params)) return undefined;
  const expected = params['expectedRevision'];
  // Omitted is §6's "no opinion": the caller trusts the anchor ladder alone.
  if (expected === undefined) return undefined;
  if (typeof expected !== 'number') {
    return unguardable(command, `its expectedRevision is a ${typeof expected}, not a number`);
  }
  const docId = params['docId'];
  if (typeof docId !== 'string') {
    return unguardable(command, `its docId is ${docId === undefined ? 'absent' : `a ${typeof docId}`}, so there is no document to compare a revision against`);
  }
  const actual = snapshot.documents.get(docId)?.revision;
  if (actual === undefined) {
    return unguardable(command, `the snapshot holds no revision for "${docId}", so a revision cannot be compared without guessing`);
  }
  if (actual === expected) return undefined;
  return {
    code: 'revision-conflict',
    message: `doc was modified since plan (rev ${expected} → ${actual})`,
    target: docId,
    details: { expectedRevision: expected, actualRevision: actual },
    correctiveHint:
      're-read the document and re-resolve the edit anchor against its current text (edit-anchors.md §3 is the first line of defense and runs before this check), then send the write with that revision; resending the same expectedRevision will refuse again, and nothing was written',
  };
}

/** A guarded command the guard cannot honestly judge — `internal`, never a pass. */
function unguardable(command: Command, why: string): CommandError {
  return {
    code: 'internal',
    message: `"${command.name}" declares guardsRevision, so its expectedRevision was meant to be compared against the document's revision, but ${why}. Nothing was written, and the revision was not treated as matching.`,
    target: command.name,
    correctiveHint:
      'the descriptor declares the guard, so the descriptor\'s validate must produce a numeric expectedRevision and a docId naming a document the snapshot carries — fix the descriptor, do not retry the command',
  };
}

/**
 * The group entry for one dispatch. An inverse names itself; an artifact is given a label by the apply (§5). An agent's
 * tool call is the step the entry belongs to (`undoFrom` selects a step by it); a user gesture has no call id.
 */
function entryFor(command: Command, payload: UndoPayload): UndoEntry {
  const step = command.issuedBy === 'agent' && command.callId !== undefined ? { callId: command.callId } : {};
  const identity = { commandId: command.id, name: command.name };
  return payload.kind === 'inverse'
    ? { kind: 'inverse', ...identity, label: `undo ${command.name}`, inverse: payload.inverse, ...step }
    : { kind: 'compensable', ...identity, label: payload.label, restore: payload.restore, ...step };
}

/**
 * Best-effort registration for the paths where the bus is already failing and a reversal beats none. It skips §5's kind
 * check on purpose — refusing a mismatched capture while the command is half applied would trade a wrong compensation for
 * an irreversible effect — and creates nothing when nothing was captured, so its id always names a group that exists.
 */
function registerIfCaptured<K extends CommandName>(frame: DispatchFrame<K>, payload: UndoPayload | undefined): string | undefined {
  const { descriptor } = frame.resolved;
  if (payload === undefined) return undefined;
  if (descriptor.mutates === 'view' || descriptor.undo === 'none') return undefined;
  return frame.bus.undo.register(frame.undoTarget, entryFor(frame.command, payload));
}

/**
 * §5's registration obligation, checked rather than trusted: a project command that declares `inverse`/`compensable`
 * and whose apply handed over nothing, or the other kind, is refused. The apply already ran, so the message says so.
 */
function registrationRefusal(
  name: CommandName,
  declared: 'inverse' | 'compensable',
  payload: UndoPayload | undefined,
): CommandError | undefined {
  const what = declared === 'inverse' ? 'inverse command' : 'restore artifact';
  const nothing =
    `Its apply had already run before this step, so whatever it changed is still in place and, ` +
    `with no ${what} captured, there is no undo group that reverses it — inspect the project before retrying. ` +
    `The activity log has a row for the change, with no undo group on it.`;
  if (payload === undefined) {
    return {
      code: 'internal',
      message: `"${name}" declares undo: '${declared}' and its apply handed the bus no ${what}. The dispatch stopped at §3's registration step; ${nothing}`,
      target: name,
      correctiveHint: `the apply must call context.undo.${declared === 'inverse' ? 'inverse(command)' : "compensate(label, restore)"} — §5 makes registration a pipeline step, and an unregistrable command reports a success it cannot honour`,
    };
  }
  if (payload.kind !== declared) {
    return {
      code: 'internal',
      message: `"${name}" declares undo: '${declared}' but its apply captured a '${payload.kind}' compensation. The dispatch stopped at §3's registration step; ${nothing}`,
      target: name,
      correctiveHint: `capture a '${declared}' compensation — the two are not interchangeable: an inverse is a command to dispatch, a restore artifact is state to put back`,
    };
  }
  return undefined;
}

function isThenable(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}
