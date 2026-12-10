/**
 * §6's ordered route ([provider-gateway.md §6](docs/architecture/provider-gateway.md)): the role's primary, then each fallback
 * the writer listed for it, in order. A target is left for the next one only on a fault another provider may not share, and
 * only before any output reached the caller. Authorisation, a partial answer, a cancelled turn and every request with no
 * fallbacks behave as a single target: its own refusal or error reaches the caller unchanged.
 */

import { EgressDeniedError } from './errors.js';
import { fallbackReasonOf } from './retry.js';
import { usageFor } from './tokens.js';
import type {
  AttemptTarget,
  ChatChunk,
  ChatRequest,
  FallbackReason,
  ModelLimits,
  ModelLimitsRequest,
  ProfileView,
  RoleResolution,
  RoleTarget,
  RouteHooks,
  StepClass,
  TaskRole,
  ThinkingLevel,
} from './types.js';

/** The route's previous target as it was sent, and the fault that ended it: what the call that took over reports it moved from. */
export interface MovedFrom {
  readonly from: { readonly profileId: string; readonly model: string };
  readonly reason: FallbackReason;
}

/** What the route reads from the gateway: the role's resolution, the profiles, the limits a target holds, and one call. */
export interface RouteDeps {
  resolve(role: TaskRole | undefined, profileId: string | undefined, step?: StepClass): RoleResolution | undefined;
  allowed(role: TaskRole, step?: StepClass): readonly string[];
  profile(id: string): ProfileView | undefined;
  /** The profile with this id, or the gateway's refusal that it has none. */
  targetOf(id: string): ProfileView;
  modelLimits(profileId: string, model: string | undefined, thinking: ThinkingLevel | undefined, request: ModelLimitsRequest): ModelLimits;
  /** One target's call. The first target is sent as the role resolved it (`target`); a fallback goes pinned to its profile. */
  complete(req: ChatRequest, signal: AbortSignal, beforeSend: (() => void) | undefined, moved: MovedFrom | undefined, target: RoleTarget | undefined): AsyncIterable<ChatChunk>;
}

export function egressRefusal(role: TaskRole | undefined): EgressDeniedError {
  return new EgressDeniedError(`Refused a request under the "${role}" role: its fallback names a profile that role may not use.`);
}

/**
 * The targets in the order they are tried. §6's stickiness: a caller that owns a turn names the destination that answered its
 * last request (`startAt`), and that destination starts the route, with the rest behind it. It is only ever a target the role
 * names now and may still use, so a profile the writer removed mid-turn leaves the route as written.
 */
function ordered(written: readonly RoleTarget[], startAt: string | undefined, allowed: readonly string[]): readonly RoleTarget[] {
  const first = written.find((candidate) => candidate.profileId === startAt && allowed.includes(candidate.profileId)) ?? written[0];
  return first === undefined ? [] : [first, ...written.filter((candidate) => candidate !== first)];
}

/** A fallback's request: pinned to its profile, with the target's model and level over the request's. */
function pinnedTo(req: ChatRequest, target: RoleTarget, profile: ProfileView): ChatRequest {
  return {
    ...req,
    profileId: profile.id,
    ...(target.model === undefined ? {} : { model: target.model }),
    ...(target.thinking === undefined ? {} : { thinking: target.thinking }),
  };
}

/** What the caller is told answered: the destination as it was sent, which is what its next request starts at. */
function answeredAt(req: ChatRequest, profile: ProfileView, target: RoleTarget | undefined): AttemptTarget {
  const thinking = req.thinking ?? target?.thinking;
  return { profileId: profile.id, model: req.model ?? target?.model ?? profile.defaultModel, ...(thinking === undefined ? {} : { thinking }) };
}

export async function* runRoute(deps: RouteDeps, req: ChatRequest, signal: AbortSignal, beforeSend?: () => void, hooks?: RouteHooks): AsyncGenerator<ChatChunk, void, undefined> {
  const routed = deps.resolve(req.role, req.profileId, req.step);
  // A request that carries an approval stamp names its own destination (`expectedRoute`), so it is pinned like one that names a
  // profile: one target, and its own refusal or fault reaches the caller instead of the route moving on.
  const written = routed === undefined || req.expectedRoute !== undefined ? [] : [routed, ...(routed.fallbacks ?? [])];
  const allowed = req.role === undefined ? [] : deps.allowed(req.role, req.step);
  const targets = ordered(written, hooks?.startAt, allowed);

  // A window refusal is the one move that needs a destination that can hold the request: its prompt estimate plus the output cap
  // the attempt will actually be sent with, the target's own settlement at the target's level. A target whose known window is
  // smaller is skipped, and one whose window nobody knows is not tried on a guess.
  const promptTokens = usageFor(req.messages, '').promptTokens;
  const holdsRequest = (target: RoleTarget): boolean => {
    const limits = deps.modelLimits(target.profileId, target.model ?? req.model, target.thinking ?? req.thinking, req);
    if (limits.contextWindow === undefined) return false;
    const cap = (req.maxOutputTokens ?? limits.maxOutputTokens) + (limits.thinkingTokens ?? 0);
    return limits.contextWindow >= promptTokens + cap;
  };
  const usable = (candidate: RoleTarget, reason: FallbackReason): boolean => {
    const profile = deps.profile(candidate.profileId);
    return profile !== undefined && allowed.includes(profile.id) && (reason !== 'context_length' || holdsRequest(candidate));
  };
  // A target the route names but the role's allow-set does not: no destination, and the only thing that makes the route's
  // misconfiguration worth a refusal rather than the target's own fault.
  const refusesAfter = (index: number): boolean =>
    targets.slice(index + 1).some((candidate) => {
      const found = deps.profile(candidate.profileId);
      return found !== undefined && !allowed.includes(found.id);
    });

  let moved: MovedFrom | undefined;
  for (let index = 0; ; ) {
    const target = targets[index];
    const profile = target === undefined ? undefined : deps.profile(target.profileId);
    const first = index === 0;
    const sent = first || target === undefined || profile === undefined ? req : pinnedTo(req, target, profile);
    const answered = profile === undefined ? undefined : answeredAt(req, profile, target);
    // Before a fallback's request opens, the caller holds the attempt to the destination's own limits and price. A refusal here is
    // the caller's, not a fault of the route: it ends the call, and the fault it came from is never rethrown.
    if (!first && answered !== undefined) hooks?.admitAttempt?.(answered);
    // Whether any output (or, from a fallback, an end) reached the caller: once the writer has seen part of an answer, another
    // provider may not silently begin it again (the transport's own rule, kept for the route).
    let reached = false;
    // A stream that ended on a fault chunk did not answer, so it is not remembered as the destination that did.
    let faulted = false;
    try {
      for await (const chunk of deps.complete(sent, signal, beforeSend, moved, first ? target : undefined)) {
        if ((chunk.delta ?? '') !== '' || (chunk.reasoningDelta ?? '') !== '' || (!first && chunk.finishReason !== undefined)) reached = true;
        if (chunk.finishReason === 'error') faulted = true;
        yield chunk;
      }
      if (answered !== undefined && !faulted) hooks?.answered?.(answered);
      return;
    } catch (fault) {
      const reason = fallbackReasonOf(fault);
      if (reason === undefined) throw fault;
      const next = reached || signal.aborted ? -1 : targets.findIndex((candidate, at) => at > index && usable(candidate, reason));
      if (next === -1 || target === undefined) throw refusesAfter(index) ? egressRefusal(req.role) : fault;
      // What the next call's trace reports it took over from: the target as it was sent, and the fault that ended it. The first
      // target is named by the profile it holds now; a fallback was only started on a profile that existed.
      const from = first || profile === undefined ? deps.targetOf(target.profileId) : profile;
      moved = { from: { profileId: target.profileId, model: sent.model ?? target.model ?? from.defaultModel }, reason };
      index = next;
    }
  }
}
