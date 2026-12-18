/**
 * Building one request for a target: the shared output settlement, the call target every request and read to a
 * profile's endpoint carries, and the `CallSpec` a chat request becomes. `gateway.ts` composes these to list
 * models, probe and ask limits; `gateway/call.ts` runs the chat specs this module builds.
 */

import { hostOf } from '../base-url.js';
import { DEFAULT_MAX_OUTPUT_TOKENS } from '../profiles.js';
import { cacheSettingsFor, policyOf } from '../adapters/cache.js';
import { effectiveOutput, type EffectiveOutput } from '../adapters/effort.js';
import { presetFor } from '../presets/index.js';
import { decodingParser, encodeToolNames, toolNameCodec, toolNamesOf } from '../tool-names.js';
import { imageBase64Of } from '../parts.js';
import { promptTokensOf } from '../tokens.js';
import type { RequestLogEntry } from '../request-log.js';
import type { CallSpec } from '../transport.js';
import type { ChatRequest, ModelCaps, ModelLimitsRequest, ProfileView, ThinkingLevel } from '../types.js';
import type { GatewayCore, Revealed, Route } from './core.js';

/** What a call to a profile's endpoint carries before the method, body and headers are added. */
export type CallTarget = Pick<CallSpec, 'profileId' | 'model' | 'host' | 'baseUrl' | 'path' | 'url' | 'secrets' | 'addressSpace' | 'timeouts' | 'local'>;

/** The request-building steps, over the gateway's core. */
export interface CallBuilder {
  readonly callTo: (profile: ProfileView, model: string, path: string, revealed: Revealed) => CallTarget;
  readonly chatSpec: (profile: ProfileView, req: ChatRequest, route: Route, jsonObject: boolean, revealed: Revealed, onAttempt?: (entry: RequestLogEntry) => void) => CallSpec;
}

/**
 * The one output settlement the request body and `modelLimits` both read (provider-gateway §3,
 * "Effective output"): the request's own cap, budget and level over the profile's, against the route's
 * caps and documented maximum. Factored so the two can never drift.
 */
export function settleOutput(
  profile: ProfileView,
  route: { readonly caps: ModelCaps; readonly modelMaxOutput?: number; readonly adapter: string },
  level: ThinkingLevel | undefined,
  request: ModelLimitsRequest,
): { readonly cap: number; readonly effective: EffectiveOutput } {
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
}

export function createCallBuilder(core: GatewayCore): CallBuilder {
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
      ...(preset.timeouts === undefined ? {} : { timeouts: { ...preset.timeouts, ...core.timeoutOverrides } }),
    };
  };

  /** What every call to a profile's endpoint carries: where it goes, the secrets to scrub, and a local server's own terms. */
  const callTo = (profile: ProfileView, model: string, path: string, revealed: Revealed): CallTarget => ({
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
      promptTokens: promptTokensOf(req.messages, adapter.id),
      ...(onAttempt === undefined ? {} : { onAttempt }),
    };
  };

  return { callTo, chatSpec };
}
