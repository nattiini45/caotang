/** routing — model routing per role and step: pins, destinations, limits and the model-hook route. Linked onto the loop context by `loop.ts`. */

import { type ChatRequest, type ModelLimits, type RoleTarget, type StepClass, type TaskRole } from '@caotang/gateway';
import { canonicalJson } from '../../util.js';
import { transmittedOutputCap } from '../output-cap.js';
import { MODEL_HOOK_OUTPUT_TOKENS } from '../../model-hooks.js';
import type { BoundModelHookRoute, Turn } from './types.js';
import type { LoopContext } from './context.js';
export interface RoutingApi {
  pinIsRolePrimary(turn: Turn, role: TaskRole | undefined): boolean;
  destinationFor(turn: Turn, role: TaskRole | undefined, step: StepClass): RoleTarget;
  limitsFor(turn: Turn, role: TaskRole | undefined, step: StepClass): ModelLimits;
  answeredKey(role: TaskRole, step: StepClass | undefined): string;
  startAtOf(turn: Turn, request: ChatRequest): RoleTarget | undefined;
  stepRouted(turn: Turn, role: TaskRole | undefined, step: StepClass | undefined): boolean;
  hookRoute(profileId?: string): BoundModelHookRoute | undefined;
  modelHookOutput(): number;
}

export function createRouting(ctx: LoopContext): RoutingApi {
  const { gateway, options } = ctx;

  /**
   * The limits of the model one call under this role and step is sent to (§6), for assembling its prompt: the step's own
   * destination when it names one, else the pins' where they still apply, else the role's route.
   */
  /**
   * Whether a turn's own pin names exactly the destination the role's planning runs on (provider-gateway §6): then the pin is
   * redundant, the request is routed by its role and step, and the role's authorised fallbacks may answer. A pin naming anything
   * else is a destination of its own, and the request is sent there alone. A session the app pins names the plan step's destination,
   * so a writer who routed planning to a profile of its own still gets that profile's route, fallbacks included.
   */
  const pinIsRolePrimary = (turn: Turn, role: TaskRole | undefined): boolean => {
    if (role === undefined || role !== options.role || turn.pins.profileId === undefined) return false;
    const route = gateway.resolveRoleRoute?.(role, 'plan') ?? gateway.resolveRoleRoute?.(role);
    return route !== undefined && route.profileId === turn.pins.profileId
      && (turn.pins.model ?? route.model) === route.model
      && (turn.pins.thinking ?? route.thinking) === route.thinking;
  };

  /**
   * The destination a call under `role` and `step` is sent to (provider-gateway §6), read the way `modelCall` reads it: the session's
   * pins when they apply, else the step's route, else the role's. A card that shows the writer which profile a paid call will use reads
   * this, so the consent and the request can never name different destinations.
   */
  const destinationFor = (turn: Turn, role: TaskRole | undefined, step: StepClass): RoleTarget => {
    const pins = role === options.role && !(pinIsRolePrimary(turn, role) || stepRouted(turn, role, step)) ? turn.pins : undefined;
    // A pin may name only a model or a level, with the profile left to the active one: it still stands for the call.
    if (pins !== undefined && (pins.profileId !== undefined || pins.model !== undefined || pins.thinking !== undefined)) {
      return { profileId: pins.profileId ?? '', ...(pins.model === undefined ? {} : { model: pins.model }), ...(pins.thinking === undefined ? {} : { thinking: pins.thinking }) };
    }
    return gateway.resolveRoleRoute?.(role ?? 'chat', step) ?? gateway.resolveRoleRoute?.(role ?? 'chat') ?? { profileId: '' };
  };

  const limitsFor = (turn: Turn, role: TaskRole | undefined, step: StepClass): ModelLimits => {
    // The destination the call is sent to — never another one: a prompt assembled on a profile it will not reach would be fitted to
    // the wrong window, so the assembly reads the send's own answer.
    const at = destinationFor(turn, role, step);
    return gateway.modelLimits(at?.profileId, at?.model, at?.thinking, { role, step });
  };

  /**
   * Where a request starts when this turn already saw that step's route move (provider-gateway §6): the destination that answered the
   * step's last request, as the step's route names it now. A route the writer changed mid-turn, or a profile that is gone, is no
   * destination, so the request starts at the role's primary again. A request naming a destination of its own carries its pin's
   * destination untouched, and a stamped request is pinned too. The memory is per step, so a draft that moved never takes over the
   * plan, and a step that was never sent still starts where the writer routed it.
   */
  const answeredKey = (role: TaskRole, step: StepClass | undefined): string => (step === undefined ? role : `${role}:${step}`);

  const startAtOf = (turn: Turn, request: ChatRequest): RoleTarget | undefined => {
    if (request.role === undefined || request.profileId !== undefined || request.expectedRoute !== undefined) return undefined;
    const answered = turn.answeredAt.get(answeredKey(request.role, request.step));
    if (answered === undefined) return undefined;
    const route = gateway.resolveRoleRoute?.(request.role, request.step) ?? gateway.resolveRoleRoute?.(request.role);
    if (route === undefined) return undefined;
    return [route, ...(route.fallbacks ?? [])].find((target) => target.profileId === answered.profileId);
  };

  /**
   * Whether a step names a destination of its own (provider-gateway §6): then the session's pins do not apply to that call, because
   * the writer routed that step deliberately. The plan step is not one: a session's pins are where its planning goes, so a pin keeps
   * the plan even when the writer set a row for it, and the pin is what the app resolved for that row anyway. A step the role names
   * no target for is not one either, so a pinned session keeps sending its calls where it did before per-step routing existed.
   */
  const stepRouted = (turn: Turn, role: TaskRole | undefined, step: StepClass | undefined): boolean => {
    if (role === undefined || step === undefined || step === 'plan') return false;
    // A pin that is not the role's own planning destination is a destination of its own — a demo turn's mock profile, a host's pinned
    // provider — and stands for every step: a step route may never move such a call, least of all off the demo to a paid provider.
    if (turn.pins.profileId !== undefined && !pinIsRolePrimary(turn, role)) return false;
    const at = gateway.resolveRoleRoute?.(role, step);
    const own = gateway.resolveRoleRoute?.(role);
    return at !== undefined && own !== undefined
      && (at.profileId !== own.profileId || at.model !== own.model || at.thinking !== own.thinking);
  };

  const hookRoute = (profileId?: string): BoundModelHookRoute | undefined => {
    const route = options.modelHookRoute?.();
    if (route === undefined) return undefined;
    const profile = gateway.profiles.get(route.profileId);
    const foreground = profileId === undefined ? gateway.profiles.active() : gateway.profiles.get(profileId);
    if (profile?.kind !== 'endpoint' || foreground?.kind === 'mock') return undefined;
    const { profileId: id, model, thinking } = route;
    return { profileId: id, model, identity: canonicalJson({ id, model, thinking: thinking ?? null, baseUrl: profile.baseUrl, preset: profile.preset ?? null, fields: profile.fields ?? null }) };
  };

  const modelHookOutput = (): number => transmittedOutputCap(
    gateway.modelLimits(undefined, undefined, 'off', { role: 'background', maxOutputTokens: MODEL_HOOK_OUTPUT_TOKENS }),
    MODEL_HOOK_OUTPUT_TOKENS,
  );

  return { pinIsRolePrimary, destinationFor, limitsFor, answeredKey, startAtOf, stepRouted, hookRoute, modelHookOutput };
}
