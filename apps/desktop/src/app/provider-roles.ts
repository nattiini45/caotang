/**
 * Task-role routing over the profile store (provider-gateway §6): which profile, model and thinking level a role's calls run on, the
 * fallbacks the role names, and the egress set a routed request is checked against. Pure reads of the store and the settings'
 * `RoleSettings`; providers.ts owns the cell the settings live in.
 */

import type { GatewayOptions, ProfileStore, ProfileView, StepClass, TaskRole, ThinkingLevel } from '@caotang/gateway';

import type { RoleRef, RoleSettings, RoleTargetRef } from './settings.js';

/**
 * What a task role's calls run on (provider-gateway §6): the profile it sends through, and the model and thinking
 * level a request under it defaults to — the role's own when it names one, else the profile's.
 */
export interface RoleResolution {
  readonly profile: ProfileView;
  readonly model: string;
  readonly thinking?: ThinkingLevel;
  /** The writer's ordered fallbacks for this role, each a profile that still exists (provider-gateway §6). */
  readonly fallbacks?: readonly { readonly profile: ProfileView; readonly model: string; readonly thinking?: ThinkingLevel }[];
}

type Destination = NonNullable<RoleResolution['fallbacks']>[number];

/**
 * The chain a role resolves by: its own `RoleRef` when the named profile still exists, else 'chat', and 'chat'
 * resolves to the active profile. A role pinned to a profile that is gone falls back to following rather than
 * failing — the settings tolerate the stale id. Undefined only when no profile exists at all.
 */
export function resolveRole(profiles: ProfileStore, roles: RoleSettings | undefined, role: TaskRole, step?: StepClass): RoleResolution | undefined {
  const ref = ownRef(roles, role);
  const profile = ref === undefined ? undefined : profiles.get(ref.profileId);
  if (ref !== undefined && profile !== undefined) {
    // A step the writer routed on its own is this role's primary for that step: its target stands where the role's own choice
    // would, with the role's fallbacks behind it. A step that follows, or names a profile that is gone, keeps the role's choice.
    const own = step === undefined ? undefined : ref.steps?.[step];
    const stepTarget = own === undefined ? undefined : profiles.get(own.profileId);
    const [chosen, target] = own !== undefined && stepTarget !== undefined ? [own, stepTarget] : [ref, profile];
    const fallbacks = roleFallbacks(profiles, ref, target);
    return { ...targetOn(target, chosen), ...(fallbacks.length === 0 ? {} : { fallbacks }) };
  }
  if (role !== 'chat') {
    // A role that follows chat takes chat's profile, model and level — never its fallbacks, and not its step choices either:
    // consent is per role, so another role's request must not reach a provider the writer authorised only for chat.
    const inherited = resolveRole(profiles, roles, 'chat');
    return inherited === undefined
      ? undefined
      : { profile: inherited.profile, model: inherited.model, ...(inherited.thinking === undefined ? {} : { thinking: inherited.thinking }) };
  }
  const active = profiles.active();
  return active === undefined ? undefined : { profile: active, model: active.defaultModel };
}

/**
 * The writer's ordered fallbacks for one role, as targets a route can name: a destination whose profile is gone, or that is the
 * profile the role (or the step) already sends to, is dropped. A fallback is a destination the writer named for this role itself
 * (provider-gateway §6), so it is read from the role's own list whatever step resolved the primary.
 */
function roleFallbacks(profiles: ProfileStore, ref: RoleRef, primary: ProfileView): Destination[] {
  return (ref.fallbacks ?? []).flatMap((target) => {
    const fallback = profiles.get(target.profileId);
    return fallback === undefined || fallback.id === primary.id ? [] : [targetOn(fallback, target)];
  });
}

/** A destination on `profile`: the model and level `ref` names, else the profile's default model and no level. */
function targetOn(profile: ProfileView, ref: RoleTargetRef): Destination {
  return { profile, model: ref.model ?? profile.defaultModel, ...(ref.thinking === undefined ? {} : { thinking: ref.thinking }) };
}

/** A destination in the gateway's shape: the profile by id, its model and any level. */
function routeOf(target: Destination): { profileId: string; model: string; thinking?: ThinkingLevel } {
  return { profileId: target.profile.id, model: target.model, ...(target.thinking === undefined ? {} : { thinking: target.thinking }) };
}

/** The role's own assignment, or `undefined` when it follows (absent or `'follow'`). */
function ownRef(roles: RoleSettings | undefined, role: TaskRole): RoleRef | undefined {
  const ref = roles?.[role];
  return ref === 'follow' ? undefined : ref;
}

/** The profiles a role's steps send to on their own. */
function stepProfiles(ref: RoleRef | undefined): string[] {
  return Object.values(ref?.steps ?? {}).flatMap((entry) => (entry === undefined ? [] : [entry.profileId]));
}

/** The profiles a resolution sends to: its own, then its fallbacks. */
const profilesOf = (resolved: RoleResolution): string[] => [resolved.profile.id, ...(resolved.fallbacks ?? []).map((entry) => entry.profile.id)];

/**
 * Whether `profileId` is one a request under `role` may send through: the profile the role resolves to, plus the fallbacks and the step
 * destinations that role itself names. A following role resolves to what 'chat' — and under 'chat', the active profile — resolves to, but
 * not to the list chat names: consent for a fallback is per role (provider-gateway §6, P9).
 */
export function roleAllows(profiles: ProfileStore, roles: RoleSettings | undefined, role: TaskRole, profileId: string): boolean {
  const resolved = resolveRole(profiles, roles, role);
  return (resolved !== undefined && profilesOf(resolved).includes(profileId)) || stepProfiles(ownRef(roles, role)).includes(profileId);
}

/**
 * The gateway's resolver seam (§6) over a cell the settings live in, read at request time: `resolve` is {@link resolveRole} in the
 * gateway's shape, and `allowed` the egress set — the destination this role and step resolve to, and every profile the role names
 * for itself (its own target, its fallbacks and its steps' targets, never another role's).
 */
export function gatewayRoles(profiles: ProfileStore, cell: { readonly current: RoleSettings | undefined }): NonNullable<GatewayOptions['roles']> {
  return {
    resolve: (role, step) => {
      const resolved = resolveRole(profiles, cell.current, role, step);
      return resolved === undefined
        ? undefined
        : { ...routeOf(resolved), ...(resolved.fallbacks === undefined ? {} : { fallbacks: resolved.fallbacks.map(routeOf) }) };
    },
    allowed: (role, step) => {
      const resolved = resolveRole(profiles, cell.current, role, step);
      if (resolved === undefined) return [];
      const ref = ownRef(cell.current, role);
      const named = ref === undefined ? [] : [ref.profileId, ...(ref.fallbacks ?? []).map((entry) => entry.profileId), ...stepProfiles(ref)];
      return [...new Set([...profilesOf(resolved), ...named])];
    },
  };
}
