/**
 * The provider gateway — [provider-gateway.md §3](docs/architecture/provider-gateway.md).
 *
 * This file is the router and the accountant. It picks the profile a request targets,
 * sends a mock profile to the mock and an endpoint profile through the transport, and
 * records what each request cost in the ledger. It does not talk HTTP and it does not
 * touch key bytes beyond the single `reveal` it makes for a request it is about to send.
 *
 * The shared state lives in `gateway/core.ts`, request building in `gateway/request.ts` and
 * one target's call in `gateway/call.ts`; this file keeps the query surface — model lists,
 * limits and the format probe — and composes them into the Gateway object.
 *
 * The order of operations is fixed, and each step is there for a reason:
 *  1. resolve the target profile (an unknown id is an error, not a fallback);
 *  2. run the egress check against the URL, before the key is decrypted, so a refused
 *     request never touches key material;
 *  3. reveal the key, then send;
 *  4. record usage in `finally`, so an abandoned, failed, or aborted request is still
 *     counted for the requests it made.
 */

import { DEFAULT_MAX_OUTPUT_TOKENS } from './profiles.js';
import { ProviderError, providerError, providerRefs } from './errors.js';
import { collectOnce } from './once.js';
import { assertEgress, probeJsonObject, requestJson } from './transport.js';
import { promptTokensOf } from './tokens.js';
import { policyOf } from './adapters/cache.js';
import { modelRowFor, presetForProfile, resolveRoute } from './presets/index.js';
import { runRoute, type RouteDeps } from './route.js';
import { createGatewayCore, ZERO } from './gateway/core.js';
import { createCallBuilder, settleOutput } from './gateway/request.js';
import { createCallRunner, ITERATOR_ABANDONED } from './gateway/call.js';
import { assertLocalOnly, assertPolicyUsable } from './confidentiality.js';
import type { Gateway, GatewayOptions } from './gateway-types.js';
import type {
  ChatChunk,
  ChatRequest,
  ModelCaps,
  ModelInfo,
  ModelLimits,
  ModelLimitsRequest,
  ProfileView,
  RouteHooks,
  ThinkingLevel,
  TokenPrice,
  Usage,
  UsageAttribution,
} from './types.js';

export type { Gateway, GatewayOptions, GatewayTraceEvent } from './gateway-types.js';

const PROBE_PROMPT = 'Reply with the JSON object {"ok": true}.';
/** The output cap the format probe asks for; the request log line records it like any other cap. */
const PROBE_MAX_TOKENS = 16;

export function createGateway(options: GatewayOptions): Gateway {
  const core = createGatewayCore(options);
  const { profiles, keys, clock, ledger, requestLog, mock, deps, roleRoute, roleAllows, profileFor, targetOf, secretsFor, routeOf } = core;
  const { callTo, chatSpec } = createCallBuilder(core);

  /**
   * The egress check, then the key reveal and the call target both read endpoints share: a refused request never touches
   * key material, and the target carries the revealed headers the transport scrubs.
   */
  const openRead = async (profile: ProfileView, model: string, path: string) => {
    const policy = core.confidentiality();
    assertLocalOnly(policy, profile);
    assertPolicyUsable(policy, profile);
    assertEgress(deps, `${profile.baseUrl}${path}`, profile.id);
    const revealed = await secretsFor(profile);
    return { revealed, target: callTo(profile, model, path, revealed) };
  };

  const runComplete = createCallRunner(core, { chatSpec, requestRoute, resolveRequestRoute, credentialRevision, callPrice });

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
    const { revealed, target } = await openRead(profile, profile.defaultModel, modelsPath);
    const json = await requestJson(deps, {
      ...target,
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
        throw providerError('network', providerRefs.modelListUnreadable(target.host), {
          reason: 'model-list-unreadable',
          ...(error.detail === undefined ? {} : { detail: error.detail }),
          rejected: true,
        });
      }
      throw error;
    });
    const models = adapter.parseModels(json);
    if (models === undefined) throw providerError('protocol', providerRefs.protocol(target.host, 'the model list had no data array'));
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
    const { revealed, target } = await openRead(profile, profile.defaultModel, path);
    const body = JSON.stringify({
      model: profile.defaultModel,
      messages: [{ role: 'user', content: PROBE_PROMPT }],
      [route.ctx.quirks.maxTokensField ?? 'max_tokens']: PROBE_MAX_TOKENS,
      stream: false,
      response_format: { type: 'json_object' },
    });
    const supported = await probeJsonObject(deps, {
      ...target,
      method: 'POST',
      accept: 'application/json',
      body,
      maxTokens: PROBE_MAX_TOKENS,
      headers: route.adapter.headers(route.ctx, revealed.secrets, 'models'),
      promptTokens: promptTokensOf([{ role: 'user', content: PROBE_PROMPT }]),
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
    setObserver: core.setObserver,
    setConfidentiality: core.setConfidentiality,
  };
}
