/**
 * `packages/bus/test/rig.ts` — the pipeline rig the suites share when they dispatch
 * through `execute()` over a hand-built entry.
 *
 * `pipeline.test.ts`, `activity-log.test.ts` and `concurrency.test.ts` each keep their own
 * `harness()` (their buses differ), but the entry they register is the same shape in all
 * three: a pass-through `validate`, `undo: 'none'` unless a test asks otherwise, a
 * `doc.write` registration, and `fake()`'s reporting wrapper so an apply does not trip
 * §8's missing-report refusal. This module owns those shared pieces.
 */

import {
  COMMAND_REGISTRY,
  err,
  ok,
  type ApplyContext,
  type CommandApply,
  type CommandDescriptor,
  type CommandRegistry,
} from '../src/index.js';

/** A fake apply, typed so a test's own parameters are contextually typed. */
export type FakeApply = (state: unknown, params: Record<string, unknown>, context: ApplyContext) => unknown;

/** Params pass through when they are a non-null object; anything else is refused as `invalid-params`. */
const passThroughValidate: CommandDescriptor['validate'] = (params) =>
  params !== null && typeof params === 'object'
    ? ok(params as Record<string, unknown>)
    : err({ code: 'invalid-params', message: 'params must be an object' });

/** A descriptor that passes params through, so a test controls the whole shape. */
export function descriptorWith(overrides: Partial<CommandDescriptor> = {}): CommandDescriptor {
  return {
    mutates: 'project',
    agentRisk: 'write-auto',
    undo: 'none',
    validate: passThroughValidate,
    ...overrides,
  };
}

/**
 * A registration built from parts, over a name from the closed set.
 *
 * **`undo: 'none'` is the default and `validate` passes params through**, and both
 * defaults are load-bearing: a helper that declared `compensable` by default
 * would make every apply that does not capture a registration refusal, which is
 * a real rule but the wrong subject for a test about step 3. A test that wants
 * the registration path asks for it by name.
 *
 * **Every fake is `CommandApply<P, unknown>`** — a project name's state type —
 * because the view entries are typed `ViewState` and a fake for one of them
 * would have to be a real view mutation, which is `view.ts`'s job, not this file's.
 */
/**
 * The descriptor half, with the defaults that keep a test about step 3 from
 * accidentally testing step 5. Split out of `fake()` so `silentFake()` can share
 * it — the two differ **only** in whether the apply reports to §8.
 */
export function entryFor(
  descriptor: Partial<CommandDescriptor>,
  apply: FakeApply,
): { descriptor: CommandDescriptor; apply: CommandApply<never, unknown> } {
  return {
    descriptor: descriptorWith({ agentRisk: 'write-confirm', ...descriptor }),
    apply: apply as CommandApply<never, unknown>,
  };
}

/**
 * `fake()` — and it makes the apply **report**, which is the requirement and a
 * default rather than a convenience.
 *
 * All sixteen shipped applies report to §8, so a fake that did not would be a
 * fake of nothing that exists, and `execute()` refuses a dispatch whose apply
 * reported nothing. Reporting here is what keeps the pipeline tests testing the
 * pipeline: the alternative was thirty call sites each remembering a rule about
 * §8, which is the same shape as a promise in a comment.
 *
 * The report is `affected: []` because a fake has no project state to read a
 * title out of, and the digest says what the fake is. A test that needs a
 * **populated** `affected` builds its own entry, or reaches for
 * `packages/store/test/activity-log.test.ts`, which drives the real applies.
 * A test that needs an apply which *fails* to report uses `silentFake()`.
 */
export function fake(
  descriptor: Partial<CommandDescriptor>,
  apply: FakeApply,
  summary: (name: string) => string = (name) => `the fake apply for ${name}`,
): { descriptor: CommandDescriptor; apply: CommandApply<never, unknown> } {
  return entryFor(descriptor, (state, params, context) => {
    const result = apply(state, params, context);
    // After the call, not before: a fake that throws must throw without having
    // reported, or the throw would read as a missing report rather than a throw.
    context.report({ affected: [], summary: summary(context.name) });
    return result;
  });
}

export function registryWith(entry: {
  descriptor: CommandDescriptor;
  apply: CommandApply<never, unknown>;
}): CommandRegistry {
  return { ...COMMAND_REGISTRY, 'doc.write': entry } as CommandRegistry;
}
