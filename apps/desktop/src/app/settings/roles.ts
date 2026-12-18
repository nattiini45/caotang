/**
 * How the task-role routing (`provider.roles`) loads (provider-gateway §6): a role's own assignment, its fallback destinations
 * and its per-step destinations, each kept only when well formed, so a hand-edited record can never widen a role past the
 * profiles it lists. Part of the settings model (settings.ts); the shapes live in model.ts.
 */
import { STEP_CLASSES, type StepClass, type ThinkingLevel } from '@caotang/gateway';
import { isRecord } from '@caotang/ids';
import type { RoleRef, RoleSettings, RoleTargetRef } from './model.js';

/** The thinking levels a role may pin, as the gateway's normalised set (provider-gateway §3). */
const THINKING_LEVELS: readonly ThinkingLevel[] = ['off', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * One destination as it loads (a role's own, a fallback or a step's): a profile id is all it needs, the model and thinking level
 * are kept when recognised, and anything malformed is dropped to absent.
 */
function normalizeRoleTarget(value: unknown): RoleTargetRef | undefined {
  if (!isRecord(value)) return undefined;
  const profileId = value['profileId'];
  if (typeof profileId !== 'string' || profileId.length === 0) return undefined;
  const model = value['model'];
  const thinking = value['thinking'];
  return {
    profileId,
    ...(typeof model === 'string' && model.length > 0 ? { model } : {}),
    ...(typeof thinking === 'string' && (THINKING_LEVELS as readonly string[]).includes(thinking)
      ? { thinking: thinking as ThinkingLevel }
      : {}),
  };
}

/**
 * A role's fallback list as it loads: at most two destinations, in order, each a profile with the fields recognised. The role's
 * own profile and a profile named twice are dropped, and so is anything malformed, so a hand-edited record can never widen a role
 * past the profiles it lists.
 */
function normalizeRoleFallbacks(value: unknown, ownProfileId: string | undefined): readonly RoleTargetRef[] {
  if (!Array.isArray(value)) return [];
  const kept: RoleTargetRef[] = [];
  for (const raw of value) {
    const target = normalizeRoleTarget(raw);
    if (target === undefined || target.profileId === ownProfileId) continue;
    if (kept.some((entry) => entry.profileId === target.profileId)) continue;
    kept.push(target);
    if (kept.length === 2) break;
  }
  return kept;
}

/**
 * One role entry as it loads: `'follow'` is valid only where the role may follow (drafting and background — 'chat'
 * has no one to follow but the active profile), and a `RoleRef` keeps the fields it recognises. A malformed entry
 * is dropped to absent, which is what following reads as.
 */
function normalizeRoleRef(value: unknown, followAllowed: boolean): RoleRef | 'follow' | undefined {
  if (value === 'follow') return followAllowed ? 'follow' : undefined;
  const target = normalizeRoleTarget(value);
  if (target === undefined || !isRecord(value)) return undefined;
  const fallbacks = normalizeRoleFallbacks(value['fallbacks'], target.profileId);
  const steps = normalizeSteps(value['steps']);
  return {
    ...target,
    ...(fallbacks.length === 0 ? {} : { fallbacks }),
    ...(steps === undefined ? {} : { steps }),
  };
}

/** A role's `steps` as they load: only the classes this build knows, each a destination; an empty one is absent. */
function normalizeSteps(value: unknown): Readonly<Partial<Record<StepClass, RoleTargetRef>>> | undefined {
  if (!isRecord(value)) return undefined;
  const steps: Partial<Record<StepClass, RoleTargetRef>> = {};
  for (const step of STEP_CLASSES) {
    const ref = normalizeRoleTarget(value[step]);
    if (ref !== undefined) steps[step] = ref;
  }
  return Object.keys(steps).length === 0 ? undefined : steps;
}

/**
 * The `provider.roles` record as it loads: unknown keys are ignored, a malformed entry is dropped, and a role left
 * absent — or set to `'follow'` — follows the chat/active choice. An entry's `profileId` is kept even when no
 * profile matches it, since resolution tolerates a missing profile. An empty record normalises to absent.
 */
export function normalizeRoleSettings(value: unknown): RoleSettings | undefined {
  if (!isRecord(value)) return undefined;
  // A mutable shape while it fills; the record that is returned is the schema's `RoleSettings`.
  const roles: { chat?: RoleRef; drafting?: RoleRef | 'follow'; background?: RoleRef | 'follow' } = {};
  const chat = normalizeRoleRef(value['chat'], false);
  if (typeof chat === 'object') roles.chat = chat;
  for (const role of ['drafting', 'background'] as const) {
    const ref = normalizeRoleRef(value[role], true);
    if (ref !== undefined) roles[role] = ref;
  }
  return roles.chat === undefined && roles.drafting === undefined && roles.background === undefined ? undefined : roles;
}
