// i18n: package-refs
/**
 * The permission gate — [command-bus.md §4](docs/architecture/command-bus.md). A pure function of (descriptor, command,
 * flow context): no I/O, no clock, no state, so §10's permission matrix runs headless.
 *
 * - `issuedBy: 'user'` is never refused: a UI gesture is its own confirmation. The grant reports whether a destructive
 *   gesture needs the confirm dialog, which is the UI's to show.
 * - `issuedBy: 'agent'` is gated by `agentRisk`: `read` and `write-auto` auto, `write-confirm` only inside an approved
 *   plan or a one-step confirm card, `never` refused unless the grant is inherited inside a compound tool's apply.
 * - **Hard-deny is checked first and is not inheritable**: no plan, card or inherited grant approves it (docs/decisions.md).
 *   `never` and hard-deny are different lists — `editor.insert` is `never` but inheritable, `project.deleteNode` is both.
 */

import type { MessageRef } from '@caotang/i18n';

import { err, ok, type CommandError, type Result } from './result.js';
import type { Command, CommandDescriptor, CommandName } from './command.js';

/** §2's four-level risk enum, named once so the gate and the descriptors agree. */
export type AgentRisk = 'read' | 'write-auto' | 'write-confirm' | 'never';

/**
 * §4's hard-deny classes, one per clause of its closing bullet — all four, though only `deletion` has a command yet: the
 * list is the gate's own vocabulary, and `test/permission.test.ts` reads §4's bullet back to prove all four are named.
 */
export type HardDenyClass =
  | 'network-egress'
  | 'deletion'
  | 'provider-profile'
  | 'project-scope';

export const HARD_DENY_CLASSES: readonly HardDenyClass[] = [
  'network-egress',
  'deletion',
  'provider-profile',
  'project-scope',
];

/**
 * Which registered names perform a hard-deny class. The membership is asserted, so the list cannot quietly grow. Each is
 * also `agentRisk: 'never'`: the descriptor's class is what §9 tabulates, the hard-deny is what makes it unapprovable.
 */
export const HARD_DENIED: Readonly<Partial<Record<CommandName, HardDenyClass>>> = {
  'project.deleteNode': 'deletion',
  // A memory note is the writer's to remove, as a node and a codex entry are (agent-harness §4, context-assembly §2 LI).
  'memory.forget': 'deletion',
  'project.restoreRun': 'deletion',
};

/** What the caller knows about the flow around this dispatch: facts about a flow, never permissions. */
export interface PermissionContext {
  /** Set by the harness once the user approves a plan card (agent-harness §2), cleared when the turn ends. */
  readonly approvedPlan?: boolean;
  /** The one-step confirm card (agent-harness §2), for a `write-confirm` call that is not part of a plan. */
  readonly confirmed?: boolean;
  /**
   * §4's grant inheritance: present only for a primitive executing inside a compound tool's own apply step, never for a
   * direct emission. The gate reads whether it is present, never what it says.
   */
  readonly inheritedGrant?: AgentRisk;
}

/** How a dispatch was allowed — the `via` an activity-log row wants. */
export type PermissionVia =
  | 'user-gesture'
  | 'auto'
  | 'approved-plan'
  | 'confirm-card'
  | 'inherited';

export interface PermissionGrant {
  /** the risk class the descriptor declares — what the gate was asked about */
  readonly risk: AgentRisk;
  /** which §4 clause allowed it */
  readonly via: PermissionVia;
  /** §4: a destructive **user** command needs a confirm dialog first, which the UI shows. */
  readonly requiresUserConfirm: boolean;
}

/**
 * The four classes' corrective paths. Each opens with "do not retry", because a hard-deny reads like a permission
 * problem a model would retry by asking for a plan. Each I7 reference's literal `message` is also the model-facing English.
 */
const HARD_DENY_HINT_REFS: Readonly<Record<HardDenyClass, MessageRef>> = {
  deletion: {
    id: 'bus.permission.hardDenied.hint.deletion',
    message:
      'do not retry and do not ask for approval — propose it in your report; deletion is UI-only. project.deleteNode is hard-denied for agents and no plan, card or mode approves it',
  },
  'network-egress': {
    id: 'bus.permission.hardDenied.hint.networkEgress',
    message:
      'do not retry — the bus has no network (§1) and the gateway owns transport; tell the user this needs doing outside Caotang rather than calling out from a tool',
  },
  'provider-profile': {
    id: 'bus.permission.hardDenied.hint.providerProfile',
    message:
      'do not retry — provider profiles are app-level settings, never a project command (§9); tell the user which profile they want and stop',
  },
  'project-scope': {
    id: 'bus.permission.hardDenied.hint.projectScope',
    message:
      'do not retry — stay inside the project the user has open; if the work needs another project, say so in your report instead of reaching into it',
  },
};

/** The hard-deny refusal. Checked before `agentRisk`, so nothing below can rescue it. */
function hardDenied(name: CommandName, hardDeny: HardDenyClass): Result<never, CommandError> {
  return err({
    code: 'hard-denied',
    message: `"${name}" is hard-denied for an agent (${hardDeny}) — the bus refused it, it was not dispatched, and nothing was written. No approved plan, confirm card or permission mode can approve this class.`,
    target: name,
    risk: 'never',
    messageRef: {
      id: 'bus.permission.hardDenied',
      message:
        '"{command}" is hard-denied for an agent ({class}) — the bus refused it, it was not dispatched, and nothing was written. No approved plan, confirm card or permission mode can approve this class.',
      values: { command: name, class: hardDeny },
    },
    correctiveHint: HARD_DENY_HINT_REFS[hardDeny].message,
    correctiveHintRef: HARD_DENY_HINT_REFS[hardDeny],
  });
}

/** The other refusals' corrective paths, each an I7 reference whose `message` is also the model-facing English. */
const DISMISS_FINDING_HINT: MessageRef = {
  id: 'bus.permission.dismissFinding.hint',
  message:
    'do not retry — dismissal is a writer judgment, so put the finding and the reason you would give in your report and let the writer dismiss it in the findings inbox',
};
const FINDING_STATUS_HINT: MessageRef = {
  id: 'bus.permission.findingStatus.hint',
  message:
    'do not retry — the agent may mark a finding fixed once its text has changed, and re-opening or dismissing is the writer’s call; say what you changed in your report',
};
const NEVER_HINT: MessageRef = {
  id: 'bus.permission.never.hint',
  message:
    'do not retry it as a direct call — either call the compound tool that owns it (scene.draft composes editor.insert and editor.replaceRange inside its own apply step, where the grant is inherited), or tell the user what you wanted to write and let them do it',
};
const CONFIRM_REQUIRED_HINT: MessageRef = {
  id: 'bus.permission.confirmRequired.hint',
  message:
    'emit it as a plan step and wait for the user to approve the plan card, or as a single op so the one-step confirm card can ask for it — do not retry it as a bare call',
};

/**
 * The agent's status refusal for `coherence.setFindingStatus` (coherence.md §6.3, §7.1), which depends on the params:
 * the agent may set only `fixed`. A dismissal is the writer's judgment. Both refusals are `hard-denied` and come before
 * any grant is read, so no plan or inherited grant carries them.
 */
function agentStatusRefusal(name: CommandName, params: unknown): Result<never, CommandError> | undefined {
  if (name !== 'coherence.setFindingStatus') return undefined;
  const status = typeof params === 'object' && params !== null ? (params as Record<string, unknown>)['status'] : undefined;
  if (status === 'fixed') return undefined;
  if (status === 'dismissed') {
    return err({
      code: 'hard-denied',
      message:
        '"coherence.setFindingStatus" with status "dismissed" is hard-denied for an agent: dismissal is a writer judgment. The bus refused it; nothing was written, and no plan, card or grant can approve it.',
      target: name,
      risk: 'never',
      messageRef: {
        id: 'bus.permission.dismissFinding',
        message:
          '"coherence.setFindingStatus" with status "dismissed" is hard-denied for an agent: dismissal is a writer judgment. The bus refused it; nothing was written, and no plan, card or grant can approve it.',
      },
      correctiveHint: DISMISS_FINDING_HINT.message,
      correctiveHintRef: DISMISS_FINDING_HINT,
    });
  }
  return err({
    code: 'hard-denied',
    message: `"coherence.setFindingStatus" with status ${JSON.stringify(status ?? null)} is refused for an agent: the agent may set only "fixed". The bus refused it; nothing was written.`,
    target: name,
    risk: 'never',
    messageRef: {
      id: 'bus.permission.findingStatus',
      message:
        '"{command}" with status {status} is refused for an agent: the agent may set only "fixed". The bus refused it; nothing was written.',
      values: { command: name, status: JSON.stringify(status ?? null) },
    },
    correctiveHint: FINDING_STATUS_HINT.message,
    correctiveHintRef: FINDING_STATUS_HINT,
  });
}

/** §4's `never`: refused with a model-facing error naming the corrective path. */
function neverRefused(name: CommandName, risk: AgentRisk): Result<never, CommandError> {
  return err({
    code: 'permission-denied',
    message: `"${name}" is a ${risk}-class command and an agent may not emit it directly. The bus refused it; nothing was written.`,
    target: name,
    risk,
    messageRef: {
      id: 'bus.permission.never',
      message: '"{command}" is a {class}-class command and an agent may not emit it directly. The bus refused it; nothing was written.',
      values: { command: name, class: risk },
    },
    correctiveHint: NEVER_HINT.message,
    correctiveHintRef: NEVER_HINT,
  });
}

/** §4's `write-confirm`: allowed only inside an approved plan or a confirm card. */
function confirmRequired(name: CommandName): Result<never, CommandError> {
  return err({
    code: 'permission-denied',
    message: `"${name}" is a write-confirm command, so it may run only inside an approved plan or behind a one-step confirm card. The bus refused it; nothing was written.`,
    target: name,
    risk: 'write-confirm',
    messageRef: {
      id: 'bus.permission.confirmRequired',
      message:
        '"{command}" is a write-confirm command, so it may run only inside an approved plan or behind a one-step confirm card. The bus refused it; nothing was written.',
      values: { command: name },
    },
    correctiveHint: CONFIRM_REQUIRED_HINT.message,
    correctiveHintRef: CONFIRM_REQUIRED_HINT,
  });
}

function grant(risk: AgentRisk, via: PermissionVia, requiresUserConfirm = false): PermissionGrant {
  return { risk, via, requiresUserConfirm };
}

/** §3's second step: the grant that let the command through, or §7's refusal — never an exception. */
export function checkPermission(
  descriptor: Pick<CommandDescriptor, 'agentRisk'>,
  command: Pick<Command, 'name' | 'issuedBy'> & { readonly params?: unknown },
  context: PermissionContext = {},
): Result<PermissionGrant, CommandError> {
  const risk = descriptor.agentRisk;
  const hardDeny = HARD_DENIED[command.name];

  if (command.issuedBy === 'user') {
    return ok(grant(risk, 'user-gesture', hardDeny !== undefined));
  }

  // Hard-deny first: checking it later would make it approvable by whatever ran before it.
  if (hardDeny !== undefined) {
    return hardDenied(command.name, hardDeny);
  }

  const statusRefusal = agentStatusRefusal(command.name, command.params);
  if (statusRefusal !== undefined) return statusRefusal;

  // Before `never` is refused: inheriting a compound tool's grant is what makes a `never`-class primitive dispatchable.
  if (context.inheritedGrant !== undefined) {
    return ok(grant(risk, 'inherited'));
  }

  switch (risk) {
    case 'read':
    case 'write-auto':
      return ok(grant(risk, 'auto'));
    case 'write-confirm':
      if (context.approvedPlan === true) return ok(grant(risk, 'approved-plan'));
      if (context.confirmed === true) return ok(grant(risk, 'confirm-card'));
      return confirmRequired(command.name);
    case 'never':
      return neverRefused(command.name, risk);
  }
}

/** The hard-deny class a name performs, or `undefined`. */
export function hardDenyClass(name: CommandName): HardDenyClass | undefined {
  return HARD_DENIED[name];
}
