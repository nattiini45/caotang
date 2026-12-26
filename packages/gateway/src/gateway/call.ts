/**
 * Running one target's call (provider-gateway.md §3, §6): the role's allow-list and approved-route checks, the
 * profile limiter, the §3 image gate, the mock or transport stream, the trace observer and the ledger entry recorded
 * in `finally`. `gateway/request.ts` builds the `CallSpec` this runner sends; `gateway.ts` passes the route and
 * limit helpers an approved request is checked against and wires the runner into `route.ts`.
 */

import { EgressDeniedError } from '../errors.js';
import { checkRequestImages } from '../parts.js';
import { CallerCancelled } from '../timing.js';
import { assertEgress, streamChat, type StreamStats } from '../transport.js';
import { assertLocalOnly, assertPolicyUsable, createRestoreStream, isLocalProvider, pseudonymiseRequest } from '../confidentiality.js';
import { ZERO, type GatewayCore } from './core.js';
import type { MovedFrom } from '../route.js';
import type { CallBuilder } from './request.js';
import type {
  ChatChunk,
  ChatRequest,
  FinishReason,
  ModelLimits,
  ModelLimitsRequest,
  ProfileView,
  RoleTarget,
  ThinkingLevel,
  TokenPrice,
} from '../types.js';

/** The abort reason a caller's `return()` or `throw()` into the stream iterator leaves in `signal.reason`. */
export const ITERATOR_ABANDONED = Symbol('iterator-abandoned');
/** The end of a stream that sent nothing: the caller stopped it first. */
const STOPPED: ChatChunk = { finishReason: 'error', usage: ZERO };

/** One target's call, as `route.ts` sends it: the role's resolution and the destination the route chose for the attempt. */
type TargetCall = (req: ChatRequest, signal: AbortSignal, beforeSend: (() => void) | undefined, moved: MovedFrom | undefined, target: RoleTarget | undefined) => AsyncGenerator<ChatChunk, void, undefined>;

/** The route and limit helpers `gateway.ts` owns; the runner checks an approved request against them before sending. */
export interface CallRunnerParts {
  readonly chatSpec: CallBuilder['chatSpec'];
  readonly requestRoute: (profile: ProfileView, model: string, thinking: ThinkingLevel | undefined, request: ModelLimitsRequest) => { readonly expected: { readonly profileId: string; readonly model: string; readonly stamp: string }; readonly limits: ModelLimits };
  readonly resolveRequestRoute: (request: Pick<ChatRequest, 'role' | 'profileId' | 'model' | 'thinking' | 'step'> & ModelLimitsRequest) => { readonly expected: { readonly profileId: string; readonly model: string; readonly stamp: string }; readonly limits: ModelLimits } | undefined;
  readonly credentialRevision: (profileId: string) => Promise<string>;
  readonly callPrice: (profileId: string, model: string, thinking?: ThinkingLevel, request?: ModelLimitsRequest) => TokenPrice | undefined;
}

export function createCallRunner(core: GatewayCore, parts: CallRunnerParts): TargetCall {
  const { chatSpec, requestRoute, resolveRequestRoute, credentialRevision, callPrice } = parts;
  const { clock, limiter, deps, ledger, mock, roleRoute, assertRoleAllows, targetOf, routeOf, secretsFor } = core;

  /** The mock's stream, its usage kept as the estimate it is. */
  async function* mockChunks(req: ChatRequest, signal: AbortSignal, stats: StreamStats): AsyncGenerator<ChatChunk, void, undefined> {
    for await (const chunk of mock.complete(req, signal)) {
      if (chunk.usage !== undefined) {
        stats.usage = chunk.usage;
        stats.usageSource = 'estimate';
      }
      yield chunk;
    }
  }

  /**
   * One target's call. §6: a request that names a role and no profile resolves through the injected router; the answer is the
   * profile it sends through, and the model and thinking level become the defaults the request's own fields still beat. A
   * resolver with no answer leaves the named-or-active rule in place. `target` is the destination the route chose for this
   * attempt: it stands in for the role's own resolution, so the allow-list still decides whether this request may be sent at all.
   */
  return async function* runComplete(req: ChatRequest, signal: AbortSignal, beforeSend: (() => void) | undefined, moved: MovedFrom | undefined, target: RoleTarget | undefined): AsyncGenerator<ChatChunk, void, undefined> {
    const routed = target ?? roleRoute(req.role, req.profileId, req.step);
    // The role-referenced set is the egress allow-list for a routed request: a role may only ever send
    // through a profile the resolver names for it. This refusal lands before any profile lookup or key reveal.
    assertRoleAllows(req.role, routed, req.step);
    const queuedProfile = targetOf(routed?.profileId ?? req.profileId);
    const queuedAt = clock.now();
    let release: (() => void) | undefined;
    try {
      release = await limiter.acquire(queuedProfile.id, req.role === 'background', signal);
    } catch (error) {
      if (!(error instanceof CallerCancelled)) throw error;
    }
    try {
      if (release === undefined || signal.aborted) {
        // The call ended while it waited for admission: one metadata-only event, and nothing was sent.
        const observe = core.observer();
        if (observe !== undefined && req.privatePayload !== true) {
          const { traceQueued } = await import('../trace.js');
          traceQueued(observe, req, queuedProfile, req.model ?? routed?.model ?? queuedProfile.defaultModel, core.nextTraceId(), queuedAt, clock, signal.reason === ITERATOR_ABANDONED);
        }
        yield STOPPED;
        return;
      }
      assertRoleAllows(req.role, routed, req.step);
      const profile = targetOf(queuedProfile.id);
      // §10: a local-only lock refuses a cloud target before the route check, the image gate, the key reveal or a socket.
      const policy = core.confidentiality();
      assertLocalOnly(policy, profile);
      assertPolicyUsable(policy, profile);
      const model = req.model ?? routed?.model ?? profile.defaultModel;
      const baseSent: ChatRequest =
        req.thinking === undefined && routed?.thinking !== undefined ? { ...req, thinking: routed.thinking } : req;
      // §10: a cloud call carries pseudonyms instead of the parties' names, and the reply's pseudonyms are restored on
      // their way to the caller. The trace and request log inside this boundary see the pseudonymised request and the
      // provider's own pseudonyms; the map itself is never sent, logged or attached to an error.
      const pseudonyms = policy !== undefined && policy.pseudonyms.length > 0 && !isLocalProvider(profile) ? policy.pseudonyms : undefined;
      const sent: ChatRequest = pseudonyms === undefined ? baseSent : pseudonymiseRequest(baseSent, pseudonyms);
      const expected = req.expectedRoute;
      if (expected !== undefined && (expected.profileId !== profile.id || expected.model !== model
        || (expected.stamp !== undefined && expected.stamp !== requestRoute(profile, model, sent.thinking, sent).expected.stamp))) {
        throw new EgressDeniedError('The approved route changed. No request was sent.');
      }
      const sendGuard = expected?.stamp === undefined && routed === undefined ? beforeSend : () => {
        if (expected?.stamp === undefined) assertRoleAllows(req.role, routed, req.step);
        else if (resolveRequestRoute(req)?.expected.stamp !== expected.stamp) {
          throw new EgressDeniedError('The approved route changed. This attempt was not sent.');
        }
        beforeSend?.();
      };
      const checkCredentials = expected?.credentialRevision === undefined ? undefined : async () => {
        if (await credentialRevision(profile.id) !== expected.credentialRevision) {
          throw new EgressDeniedError('The approved provider credentials changed. This attempt was not sent.');
        }
      };
      // §3's image gate, before anything is sent or any key is revealed: a request carrying image
      // parts needs the active model's `vision` capability and must fit the route's image caps.
      // A refusal names the remedy and never carries the bytes.
      const route = profile.kind === 'mock' ? undefined : routeOf(profile, model);
      const imageProblem = checkRequestImages(sent.messages, route?.ctx.caps ?? mock.modelCaps(profile.id, model), route?.adapter.id, model);
      if (imageProblem !== undefined) throw new EgressDeniedError(imageProblem);
      const startedAt = clock.now();
      const price = callPrice(profile.id, model, sent.thinking, sent);
      const stats: StreamStats = { attempts: 0, usage: undefined };
      const observe = core.observer();
      const traceId = observe === undefined || sent.privatePayload === true ? undefined : core.nextTraceId();
      const traceReady = observe === undefined || traceId === undefined
        ? undefined
        : import('../trace.js').then(
          ({ startTrace }) => startTrace(observe, sent, profile, model, traceId, clock, ITERATOR_ABANDONED, moved),
          () => undefined,
        );
      let trace: Awaited<typeof traceReady>;
      let limited = false;
      let finished: FinishReason | undefined;

      try {
        let source: AsyncIterable<ChatChunk>;
        if (route === undefined) {
          if (traceReady !== undefined) {
            trace = await traceReady;
            if (signal.aborted) {
              yield STOPPED;
              return;
            }
          }
          sendGuard?.();
          stats.attempts = 1;
          trace?.request([]);
          source = mockChunks(sent, signal, stats);
        } else {
          // On Chat Completions the §5 probe answer governs, and a capability row that names jsonObject false can refuse it — but a
          // row that says nothing leaves the probe to decide. The other routes have no probe: their row says it.
          const asksJson = sent.responseFormat !== undefined && sent.responseFormat !== 'text';
          const jsonObject =
            asksJson &&
            (route.adapter.id === 'openai-chat'
              ? profile.responseFormat?.supportsJsonObject === true && route.ctx.caps.jsonObject !== false
              : route.ctx.caps.jsonObject === true);
          assertEgress(deps, `${profile.baseUrl}${route.adapter.completePath(model)}`, profile.id);
          const revealed = await secretsFor(profile, expected?.credentialRevision);
          if (traceReady !== undefined) trace = await traceReady;
          trace?.request(revealed.redact);
          if (signal.aborted) {
            yield STOPPED;
            return;
          }
          source = streamChat(deps, {
            ...chatSpec(profile, sent, route, jsonObject, revealed, trace?.attempt),
            signal,
            onRateLimit: (delayMs: number) => {
              limited = true;
              limiter.rateLimited(profile.id, delayMs);
            },
            ...(checkCredentials === undefined ? {} : { beforeAttempt: checkCredentials }),
            ...(sendGuard === undefined ? {} : { beforeSend: sendGuard }),
          }, stats);
        }
        // A structured reply (one the request asked for as a JSON schema) is restored inside its JSON string values.
        const restorer = pseudonyms === undefined ? undefined : createRestoreStream(pseudonyms, { structured: typeof sent.responseFormat === 'object' });
        for await (const chunk of source) {
          if (chunk.finishReason !== undefined) finished = chunk.finishReason;
          trace?.chunk(chunk, stats, signal);
          yield restorer === undefined ? chunk : restorer.step(chunk);
        }
        const tail = restorer?.end();
        if (tail !== undefined) yield tail;
        if (route !== undefined && !limited && finished !== undefined && finished !== 'error') limiter.succeeded(profile.id);
      } catch (error) {
        if (trace === undefined && traceReady !== undefined) trace = await traceReady;
        trace?.fail(error);
        throw error;
      } finally {
        trace?.end(stats, signal);
        if (stats.attempts > 0) {
          ledger.record(
            { profileId: profile.id, model, turnId: req.turnId ?? req.usageTurnId, sessionId: req.sessionId, agentPath: req.agentPath, role: req.role, ...(req.step === undefined ? {} : { step: req.step }), at: startedAt, pricePer1k: price },
            { ...(stats.usage ?? ZERO), source: profile.kind === 'mock' ? 'provider' : stats.usageSource ?? 'estimate' },
            stats.attempts,
          );
        }
      }
    } finally {
      release?.();
    }
  };
}
