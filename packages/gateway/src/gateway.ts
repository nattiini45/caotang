/**
 * The provider gateway — [provider-gateway.md §3](docs/architecture/provider-gateway.md).
 *
 * This file is the router and the accountant. It picks the profile a request targets,
 * sends a mock profile to the mock and an endpoint profile through the transport, and
 * records what each request cost in the ledger. It does not talk HTTP and it does not
 * touch key bytes beyond the single `reveal` it makes for a request it is about to send.
 *
 * The order of operations is fixed, and each step is there for a reason:
 *  1. resolve the target profile (an unknown id is an error, not a fallback);
 *  2. run the egress check against the URL, before the key is decrypted, so a refused
 *     request never touches key material;
 *  3. reveal the key, then send;
 *  4. record usage in `finally`, so an abandoned, failed, or aborted request is still
 *     counted for the requests it made.
 */

import { systemClock } from './clock.js';
import { hostOf, originOf } from './base-url.js';
import { DEFAULT_MAX_OUTPUT_TOKENS } from './profiles.js';
import { EgressDeniedError, ProfileError, ProviderError, providerError, providerRefs, renderRef } from './errors.js';
import { UsageLedger } from './ledger.js';
import { createMockProvider } from './mock/mock-provider.js';
import { collectOnce } from './once.js';
import { RequestLog, type RequestLogEntry } from './request-log.js';
import { DEFAULT_RETRY, DEFAULT_TIMEOUTS } from './retry.js';
import { assertEgress, probeJsonObject, requestJson, streamChat, type CallSpec, type FetchLike, type StreamStats, type TransportDeps } from './transport.js';
import { defaultConcurrency, ProfileLimiter } from './limiter.js';
import { CallerCancelled } from './timing.js';
import { checkRequestImages, imageBase64Of } from './parts.js';
import { usageFor } from './tokens.js';
import { cacheSettingsFor, policyOf } from './adapters/cache.js';
import { adapterFor } from './adapters/index.js';
import { effectiveOutput, type EffectiveOutput } from './adapters/effort.js';
import { modelRowFor, presetFor, presetForProfile, resolveRoute } from './presets/index.js';
import type { AdapterContext, CallSecrets, ProviderAdapter, RouteSpec } from './adapters/types.js';
import { decodingParser, encodeToolNames, toolNameCodec, toolNamesOf } from './tool-names.js';
import type { Gateway, GatewayOptions } from './gateway-types.js';
import { runRoute, type MovedFrom, type RouteDeps } from './route.js';
import type {
  ChatChunk,
  ChatRequest,
  FinishReason,
  ModelCaps,
  ModelInfo,
  ModelLimits,
  ModelLimitsRequest,
  ProfileView,
  RoleResolver,
  RoleTarget,
  RouteHooks,
  StepClass,
  TaskRole,
  ThinkingLevel,
  TokenPrice,
  Usage,
  UsageAttribution,
} from './types.js';

export type { Gateway, GatewayOptions, GatewayTraceEvent } from './gateway-types.js';

const ZERO: Usage = { promptTokens: 0, completionTokens: 0 };
/** The end of a stream that sent nothing: the caller stopped it first. */
const STOPPED: ChatChunk = { finishReason: 'error', usage: ZERO };
const PROBE_PROMPT = 'Reply with the JSON object {"ok": true}.';
/** The output cap the format probe asks for; the request log line records it like any other cap. */
const PROBE_MAX_TOKENS = 16;
const ITERATOR_ABANDONED = Symbol('iterator-abandoned');

/** The route a (profile, model) pair speaks, as `routeOf` resolves it. */
interface Route {
  readonly adapter: ProviderAdapter;
  readonly ctx: AdapterContext;
  readonly spec: RouteSpec;
}

/** One call's opened payload: the key and custom headers, and every value the transport must redact. */
interface Revealed {
  readonly secrets: CallSecrets;
  readonly redact: string[];
}

export function createGateway(options: GatewayOptions): Gateway {
  const { profiles, keys } = options;
  const clock = options.clock ?? systemClock;
  const limiter = new ProfileLimiter(
    clock,
    (id) => {
      const profile = profiles.get(id);
      if (profile === undefined) return defaultConcurrency('endpoint', undefined);
      return options.concurrency?.policy?.(profile) ?? defaultConcurrency(profile.kind, presetForProfile(profile));
    },
    options.concurrency?.successesPerStep,
  );
  const ledger = options.ledger ?? new UsageLedger(clock);
  const requestLog = options.requestLog ?? new RequestLog();
  const mock = options.mock ?? createMockProvider();
  const fetchImpl: FetchLike = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  let calls = 0;
  let observer = options.observe;

  const deps: TransportDeps = {
    fetch: fetchImpl,
    clock,
    random: options.random ?? Math.random,
    timeouts: { ...DEFAULT_TIMEOUTS, ...options.timeouts },
    retry: { ...DEFAULT_RETRY, ...options.retry },
    log: requestLog,
    ...(options.supportsAddressSpace === undefined ? {} : { supportsAddressSpace: options.supportsAddressSpace }),
    ...(options.loopbackPermission === undefined ? {} : { loopbackPermission: options.loopbackPermission }),
    // The egress pin is the profile a request resolved to, read live from the store, so
    // a key can only ever reach the origin it was entered for — never another profile's.
    profileOrigin: (profileId) => {
      const profile = profiles.get(profileId);
      return profile !== undefined && profile.kind === 'endpoint' ? originOf(profile.baseUrl) : undefined;
    },
  };

  /**
   * What a call to a model server on this computer adds: the address space to declare, its preset's deadlines (the
   * gateway's own settings still win), and the words for a failure. Nothing for any other profile.
   */
  const localCall = (profile: ProfileView): Pick<CallSpec, 'addressSpace' | 'timeouts' | 'local'> | Record<string, never> => {
    const preset = presetFor(profile.preset);
    if (profile.kind !== 'endpoint' || preset?.local === undefined) return {};
    return {
      addressSpace: 'loopback',
      local: { product: preset.local.product, corsFix: preset.local.corsFix },
      ...(preset.timeouts === undefined ? {} : { timeouts: { ...preset.timeouts, ...options.timeouts } }),
    };
  };

  /**
   * §6's routing of one request: a request that names a role and no profile resolves through the injected router, and the
   * answer's profile, model and thinking level stand in for the ones the request leaves unset. `complete` sends through it and
   * `modelLimits` settles against it, so a role-routed call is reserved and priced on the route it is sent through.
   */
  const roleRoute = (role: TaskRole | undefined, profileId: string | undefined, step?: StepClass): ReturnType<RoleResolver['resolve']> =>
    role === undefined || profileId !== undefined ? undefined : options.roles?.resolve(role, step);

  const roleAllows = (role: TaskRole | undefined, routed: RoleTarget | undefined, step?: StepClass): boolean =>
    routed === undefined || (role !== undefined && options.roles?.allowed(role, step).includes(routed.profileId) === true);

  function assertRoleAllows(role: TaskRole | undefined, routed: RoleTarget | undefined, step?: StepClass): void {
    if (!roleAllows(role, routed, step)) {
      throw new EgressDeniedError(`Refused a request under the "${role}" role: it resolved to a profile that role may not use.`);
    }
  }

  /** The profile named, else the active one; undefined when there is none. */
  const profileFor = (profileId: string | undefined): ProfileView | undefined =>
    profileId === undefined ? profiles.active() : profiles.get(profileId);

  /** The profile a request targets: the one named, else the active one. Never a silent fallback. */
  const targetOf = (profileId: string | undefined): ProfileView => {
    const found = profileFor(profileId);
    if (found !== undefined) return found;
    const ref = profileId === undefined ? providerRefs.noActive() : providerRefs.notFound(profileId);
    throw new ProfileError(profileId === undefined ? 'no-active' : 'not-found', renderRef(ref), { messageRef: ref });
  };

  /**
   * Opens the sealed payload for one call: the API key and any custom headers, plus
   * every value the transport must redact. Only reached after the egress check has
   * passed, so a refused request never touches key material.
   */
  const secretsFor = async (profile: ProfileView, expectedRevision?: string): Promise<Revealed> => {
    if (profile.kind === 'mock') return { secrets: {}, redact: [] };
    const payload = expectedRevision === undefined
      ? await keys.revealPayload(profile.id)
      : await keys.revealPayload(profile.id, expectedRevision);
    const apiKey = payload?.apiKey === '' ? undefined : payload?.apiKey;
    if (apiKey === undefined && profile.hasKey) {
      const ref = providerRefs.missingKey(profile.name);
      throw new ProfileError('key-unreadable', renderRef(ref), { messageRef: ref });
    }
    const headers = Object.entries(payload?.customHeaders ?? {}).map(([name, value]) => ({ name, value }));
    const redact = [apiKey, ...headers.map((h) => h.value)].filter((v): v is string => v !== undefined && v !== '');
    return {
      secrets: { ...(apiKey === undefined ? {} : { apiKey }), ...(headers.length === 0 ? {} : { headers }) },
      redact,
    };
  };

  /**
   * The route a (profile, model) pair speaks: the preset's adapter, overridden by the
   * preset's per-model route map (OpenCode), with the model's capability row. A
   * profile at api.openai.com or api.anthropic.com takes that host's preset; any other
   * profile with no known preset resolves to the generic OpenAI-Chat route.
   */
  const routeOf = (profile: ProfileView, model: string): Route => {
    const spec = resolveRoute(profile, model);
    return {
      adapter: adapterFor(spec.adapter),
      spec,
      ctx: {
        baseUrl: profile.baseUrl,
        model,
        quirks: spec.quirks,
        caps: spec.caps,
        ...(spec.modelMaxOutput === undefined ? {} : { modelMaxOutput: spec.modelMaxOutput }),
      },
    };
  };

  /**
   * The one output settlement the request body and `modelLimits` both read (provider-gateway §3,
   * "Effective output"): the request's own cap, budget and level over the profile's, against the route's
   * caps and documented maximum. Factored so the two can never drift.
   */
  const settleOutput = (
    profile: ProfileView,
    route: { readonly caps: ModelCaps; readonly modelMaxOutput?: number; readonly adapter: string },
    level: ThinkingLevel | undefined,
    request: ModelLimitsRequest,
  ): { readonly cap: number; readonly effective: EffectiveOutput } => {
    const cap = request.maxOutputTokens ?? profile.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const effective = effectiveOutput({
      cap,
      capIsDefault: request.maxOutputTokens === undefined && profile.maxOutputTokens === undefined,
      level,
      budget: request.reasoningBudget,
      caps: route.caps,
      modelMaxOutput: route.modelMaxOutput,
      style: route.adapter === 'anthropic-messages' ? (route.caps.effortStyle ?? 'anthropic') : undefined,
    });
    return { cap, effective };
  };

  /** What every call to a profile's endpoint carries: where it goes, the secrets to scrub, and a local server's own terms. */
  const callTo = (profile: ProfileView, model: string, path: string, revealed: Revealed) => ({
    profileId: profile.id,
    model,
    host: hostOf(profile.baseUrl),
    baseUrl: profile.baseUrl,
    path,
    url: `${profile.baseUrl}${path}`,
    secrets: revealed.redact,
    ...localCall(profile),
  });

  const chatSpec = (profile: ProfileView, req: ChatRequest, route: Route, jsonObject: boolean, revealed: Revealed, onAttempt?: (entry: RequestLogEntry) => void): CallSpec => {
    const { adapter, ctx } = route;
    const { effective } = settleOutput(profile, route.spec, req.thinking, req);
    // Prompt caching (§3): the request's policy, else on, against what the model's row says the route does.
    const cache = cacheSettingsFor(policyOf(req.cache), ctx.caps, profile.id, req);
    // Tool names go out in their wire-safe form and the assembled calls come back by their registry names (tool-names.ts).
    const names = toolNameCodec(toolNamesOf(req));
    // No built-in default (provider-gateway §2, "Request parameters"): a temperature goes out only when the request or the
    // profile sets one, and the adapter drops it where the caps deny it.
    const temperature = req.temperature ?? profile.temperature;
    const body = adapter.buildBody({
      req: encodeToolNames(req, names),
      ctx,
      ...(temperature === undefined ? {} : { temperature }),
      effective,
      jsonObject,
      ...(cache === undefined ? {} : { cache }),
    });
    return {
      ...callTo(profile, ctx.model, adapter.completePath(ctx.model), revealed),
      method: 'POST',
      accept: 'text/event-stream',
      body: JSON.stringify(body),
      maxTokens: effective.maxTokens,
      headers: adapter.headers(ctx, revealed.secrets, 'complete'),
      // The redaction list carries the key and headers, plus every image's base64 form:
      // a provider that echoes the request body in an error has the image scrubbed like a secret.
      secrets: [...revealed.redact, ...imageBase64Of(req.messages)],
      ...(req.privatePayload === true ? { privatePayload: true as const } : {}),
      createParser: () => decodingParser(adapter.createStreamParser(ctx), names),
      promptTokens: usageFor(req.messages, '', adapter.id).promptTokens,
      ...(onAttempt === undefined ? {} : { onAttempt }),
    };
  };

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
  async function* runComplete(req: ChatRequest, signal: AbortSignal, beforeSend: (() => void) | undefined, moved: MovedFrom | undefined, target: RoleTarget | undefined): AsyncGenerator<ChatChunk, void, undefined> {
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
        const observe = observer;
        if (observe !== undefined && req.privatePayload !== true) {
          const { traceQueued } = await import('./trace.js');
          traceQueued(observe, req, queuedProfile, req.model ?? routed?.model ?? queuedProfile.defaultModel, ++calls, queuedAt, clock, signal.reason === ITERATOR_ABANDONED);
        }
        yield STOPPED;
        return;
      }
      assertRoleAllows(req.role, routed, req.step);
      const profile = targetOf(queuedProfile.id);
      const model = req.model ?? routed?.model ?? profile.defaultModel;
      const sent: ChatRequest =
        req.thinking === undefined && routed?.thinking !== undefined ? { ...req, thinking: routed.thinking } : req;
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
      const observe = observer;
      const traceId = observe === undefined || sent.privatePayload === true ? undefined : ++calls;
      const traceReady = observe === undefined || traceId === undefined
        ? undefined
        : import('./trace.js').then(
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
        for await (const chunk of source) {
          if (chunk.finishReason !== undefined) finished = chunk.finishReason;
          trace?.chunk(chunk, stats, signal);
          yield chunk;
        }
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
  }

  const routeDeps: RouteDeps = {
    resolve: roleRoute,
    allowed: (role, step) => options.roles?.allowed(role, step) ?? [],
    profile: (id) => profiles.get(id),
    targetOf: (id) => targetOf(id),
    modelLimits: (profileId, model, thinking, request) => modelLimits(profileId, model, thinking, request),
    complete: runComplete,
  };

  function complete(req: ChatRequest, signal?: AbortSignal, beforeSend?: () => void, hooks?: RouteHooks): AsyncIterableIterator<ChatChunk> {
    const controller = new AbortController();
    const combined = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
    const iterator = runRoute(routeDeps, req, combined, beforeSend, hooks);
    return {
      [Symbol.asyncIterator]() { return this; },
      next: (...args) => iterator.next(...args),
      return: (value) => {
        controller.abort(ITERATOR_ABANDONED);
        return iterator.return(value);
      },
      throw: (error) => {
        controller.abort(ITERATOR_ABANDONED);
        return iterator.throw(error);
      },
    };
  }

  /** What `listModels` last reported, per profile. The limits an assembly reads come from here, so they are as fresh as that listing. */
  const reported = new Map<string, readonly ModelInfo[]>();

  async function listModels(profileId: string): Promise<ModelInfo[]> {
    const profile = targetOf(profileId);
    if (profile.kind === 'mock') {
      const models = await mock.listModels(profile.id);
      reported.set(profile.id, models);
      return models;
    }

    const { adapter, ctx } = routeOf(profile, profile.defaultModel);
    // A preset with no listing route (Cohere's compatibility layer) answers from its
    // table; an adapter may also return null for a route without one. The preset is the
    // effective one — a first-party host's pin included — so the table is the one the
    // requests actually speak (provider-gateway §2).
    const preset = presetForProfile(profile);
    const modelsPath = preset?.noModelsRoute === true ? null : adapter.modelsPath(ctx);
    if (modelsPath === null) {
      // The route has no listing endpoint: the preset's table is the catalogue.
      const models: ModelInfo[] = (preset?.models ?? [])
        .filter((row) => !row.pattern.includes('*'))
        .map((row) => ({
          id: row.pattern,
          ...(row.contextWindow === undefined ? {} : { contextWindow: row.contextWindow }),
          ...(row.maxOutputTokens === undefined ? {} : { maxOutputTokens: row.maxOutputTokens }),
          ...(row.pricePer1k === undefined ? {} : { pricePer1k: { ...row.pricePer1k } }),
        }));
      reported.set(profile.id, models);
      return models;
    }
    assertEgress(deps, `${profile.baseUrl}${modelsPath}`, profile.id);
    const revealed = await secretsFor(profile);
    const host = hostOf(profile.baseUrl);
    const json = await requestJson(deps, {
      ...callTo(profile, profile.defaultModel, modelsPath, revealed),
      method: 'GET',
      accept: 'application/json',
      headers: adapter.headers(ctx, revealed.secrets, 'models'),
      promptTokens: 0,
    }).catch((error: unknown) => {
      // A preset whose chat route a page reaches can still have a model list it may not read (provider-gateway §9). "Could not
      // reach the host, check your connection" would be false for that route and send the writer to the wrong setting — but only
      // where the row records the list as one a page cannot read, because for every other preset a rejected list really is a
      // network failure and must keep saying so.
      if (error instanceof ProviderError && error.rejected && preset?.corsModelsRoute === 'unreadable') {
        throw providerError('network', providerRefs.modelListUnreadable(host), {
          reason: 'model-list-unreadable',
          ...(error.detail === undefined ? {} : { detail: error.detail }),
          rejected: true,
        });
      }
      throw error;
    });
    const models = adapter.parseModels(json);
    if (models === undefined) throw providerError('protocol', providerRefs.protocol(host, 'the model list had no data array'));
    reported.set(profile.id, models);
    return models;
  }

  function modelLimits(profileId?: string, model?: string, askedThinking?: ThinkingLevel, request?: ModelLimitsRequest): ModelLimits {
    // The route `complete` would send the same request through: a role with no named profile resolves as it does there.
    const routed = roleRoute(request?.role, profileId, request?.step);
    const profile = profileFor(routed?.profileId ?? profileId);
    if (profile === undefined) return { maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS };
    const modelId = model ?? routed?.model ?? profile.defaultModel;
    const thinking = askedThinking ?? routed?.thinking;
    const info = reported.get(profile.id)?.find((item) => item.id === modelId);
    // The effective preset's capability row fills what the live listing did not report — the host
    // pin included, so a pinned profile's limits are the pinned preset's (provider-gateway §2).
    const preset = presetForProfile(profile);
    const row = preset === undefined ? undefined : modelRowFor(preset, modelId);
    const spec = resolveRoute(profile, modelId);
    const price = profile.pricePer1k ?? info?.pricePer1k ?? row?.pricePer1k;
    const contextWindow = info?.contextWindow ?? row?.contextWindow;
    const maxOutputTokens = profile.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
    const modelMaxOutputTokens = info?.maxOutputTokens ?? row?.maxOutputTokens;
    // The same settlement the request makes (provider-gateway §3, "Effective output"), with the request's own
    // cap and budget standing in for the ones it will send: `thinkingTokens` is the transmitted cap's excess
    // over the base cap — the lift implicit thinking earns included — so a run limit and a cost estimate
    // reserve what is sent.
    const { cap, effective: settled } = settleOutput(profile, spec, thinking, request ?? {});
    const thinkingTokens = settled.maxTokens > cap ? settled.maxTokens - cap : undefined;
    // The forecast's cache terms (§3, "Prompt caching"): only when this profile caches and the row says how a read is priced.
    const policy = policyOf(request?.cache);
    const caching =
      policy.mode === 'auto' && (spec.caps.cache === 'explicit' || spec.caps.cache === 'automatic') ? spec.caps : undefined;
    // Anthropic's hour-long lifetime writes at twice the prompt price, not the row's 1.25.
    const writeMultiplier = policy.ttl === '1h' && spec.adapter === 'anthropic-messages' ? 2 : caching?.cacheWriteMultiplier;
    const cache =
      caching?.cacheReadMultiplier === undefined
        ? undefined
        : {
            readMultiplier: caching.cacheReadMultiplier,
            ...(writeMultiplier === undefined ? {} : { writeMultiplier }),
            ...(caching.cacheMinTokens === undefined ? {} : { minTokens: caching.cacheMinTokens }),
          };
    return {
      ...(contextWindow === undefined ? {} : { contextWindow }),
      maxOutputTokens,
      ...(modelMaxOutputTokens === undefined ? {} : { modelMaxOutputTokens }),
      ...(thinkingTokens === undefined ? {} : { thinkingTokens }),
      ...(price === undefined ? {} : { pricePer1k: { prompt: price.prompt, completion: price.completion } }),
      ...(cache === undefined ? {} : { cache }),
    };
  }

  function requestRoute(profile: ProfileView, model: string, thinking: ThinkingLevel | undefined, request: ModelLimitsRequest) {
    const limits = modelLimits(profile.id, model, thinking, request);
    const stamp = JSON.stringify([
      profile.id, profile.kind, profile.baseUrl, profile.preset,
      Object.entries(profile.fields ?? {}).sort(), resolveRoute(profile, model).adapter, model, thinking, request.maxOutputTokens, limits,
    ]);
    return { expected: { profileId: profile.id, model, stamp }, limits };
  }

  function resolveRequestRoute(request: Pick<ChatRequest, 'role' | 'profileId' | 'model' | 'thinking' | 'step'> & ModelLimitsRequest) {
    const routed = roleRoute(request.role, request.profileId, request.step);
    if (!roleAllows(request.role, routed, request.step)) return undefined;
    const profile = profileFor(routed?.profileId ?? request.profileId);
    if (profile === undefined) return undefined;
    return requestRoute(profile, request.model ?? routed?.model ?? profile.defaultModel, request.thinking ?? routed?.thinking, request);
  }

  async function credentialRevision(profileId: string): Promise<string> {
    return targetOf(profileId).kind === 'mock' ? 'mock' : keys.credentialRevision(profileId);
  }

  async function probeResponseFormat(profileId?: string): Promise<boolean> {
    const profile = targetOf(profileId);
    const attempt = profile.verification?.kind === 'checking' ? profile.verification.attempt : undefined;
    const record = (supportsJsonObject: boolean): boolean => {
      profiles.recordProbe(profile.id, { supportsJsonObject, probedAt: clock.now() }, attempt);
      return supportsJsonObject;
    };
    if (profile.kind === 'mock') return record(true);

    // `response_format` is a Chat Completions concept: only an openai-chat route is probed. The other routes answer from the
    // model row without spending a request (Responses takes JSON mode as `text.format`; Messages has none).
    const route = routeOf(profile, profile.defaultModel);
    if (route.adapter.id !== 'openai-chat') return record(route.ctx.caps.jsonObject === true);

    const path = route.adapter.completePath(profile.defaultModel);
    assertEgress(deps, `${profile.baseUrl}${path}`, profile.id);
    const revealed = await secretsFor(profile);
    const body = JSON.stringify({
      model: profile.defaultModel,
      messages: [{ role: 'user', content: PROBE_PROMPT }],
      [route.ctx.quirks.maxTokensField ?? 'max_tokens']: PROBE_MAX_TOKENS,
      stream: false,
      response_format: { type: 'json_object' },
    });
    const supported = await probeJsonObject(deps, {
      ...callTo(profile, profile.defaultModel, path, revealed),
      method: 'POST',
      accept: 'application/json',
      body,
      maxTokens: PROBE_MAX_TOKENS,
      headers: route.adapter.headers(route.ctx, revealed.secrets, 'models'),
      promptTokens: usageFor([{ role: 'user', content: PROBE_PROMPT }], '').promptTokens,
    });
    record(supported);
    ledger.record({ profileId: profile.id, model: profile.defaultModel, at: clock.now() }, ZERO, 1);
    return supported;
  }

  function modelCaps(profileId?: string, model?: string): ModelCaps {
    const profile = profileFor(profileId);
    if (profile === undefined) return {};
    // A mock profile has no route of its own: its row is the mock's, as the mock says it.
    if (profile.kind === 'mock') return mock.modelCaps(profile.id, model);
    return routeOf(profile, model ?? profile.defaultModel).ctx.caps;
  }

  function callPrice(profileId: string, model: string, thinking?: ThinkingLevel, request?: ModelLimitsRequest): TokenPrice | undefined {
    const limits = modelLimits(profileId, model, thinking, request);
    if (limits.pricePer1k === undefined) return undefined;
    return {
      ...limits.pricePer1k,
      ...(limits.cache === undefined ? {} : {
        cachedPrompt: limits.pricePer1k.prompt * limits.cache.readMultiplier,
        cacheWritePrompt: limits.pricePer1k.prompt * (limits.cache.writeMultiplier ?? 1),
      }),
    };
  }

  function accountTokens(usage: Usage, by: UsageAttribution): void {
    ledger.record(
      { ...by, pricePer1k: by.pricePer1k ?? callPrice(by.profileId, by.model), at: by.at ?? clock.now() },
      usage,
      1,
    );
  }

  return {
    profiles,
    ledger,
    requestLog,
    complete: (req, signal, beforeSend, route) => complete(req, signal, beforeSend, route),
    completeOnce: (req, signal, beforeSend) => collectOnce(complete(req, signal, beforeSend), signal),
    listModels,
    modelLimits,
    resolveRequestRoute,
    credentialRevision,
    modelCaps,
    accountTokens,
    probeResponseFormat,
    resolveRoleRoute: (role, step) => roleRoute(role, undefined, step),
    setObserver: (observe) => {
      observer = observe;
    },
  };
}
