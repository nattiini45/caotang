/**
 * The gateway's shared state and resolution steps (provider-gateway.md §3–§6): the stores and transport deps a call
 * runs against, the role and profile a request targets, the key payload a call reveals after the egress check, and
 * the route a (profile, model) pair speaks.
 *
 * Every other module under `gateway/` takes this core and adds one stage on top of it: building the request
 * (`request.ts`), running one target's call (`call.ts`). `gateway.ts` keeps the query surface — model lists, limits,
 * the format probe — and composes the Gateway object the rest of the app calls.
 */

import { systemClock } from '../clock.js';
import type { Clock } from '../clock.js';
import { originOf } from '../base-url.js';
import { EgressDeniedError, ProfileError, providerRefs, renderRef } from '../errors.js';
import { UsageLedger } from '../ledger.js';
import { createMockProvider, type MockProvider } from '../mock/mock-provider.js';
import { RequestLog } from '../request-log.js';
import { DEFAULT_RETRY, DEFAULT_TIMEOUTS, type TransportTimeouts } from '../retry.js';
import type { FetchLike, TransportDeps } from '../transport.js';
import { defaultConcurrency, ProfileLimiter } from '../limiter.js';
import { adapterFor } from '../adapters/index.js';
import type { AdapterContext, CallSecrets, ProviderAdapter, RouteSpec } from '../adapters/types.js';
import { presetForProfile, resolveRoute } from '../presets/index.js';
import type { GatewayOptions, GatewayTraceEvent } from '../gateway-types.js';
import type { ConfidentialityPolicy } from '../confidentiality.js';
import type { KeyStore } from '../keys/key-store.js';
import type { ProfileStore } from '../profiles.js';
import type {
  ProfileView,
  RoleResolution,
  RoleResolver,
  RoleTarget,
  StepClass,
  TaskRole,
  Usage,
} from '../types.js';

/** The zero usage a request that sent nothing is charged at. */
export const ZERO: Usage = { promptTokens: 0, completionTokens: 0 };

/** The route a (profile, model) pair speaks, as `routeOf` resolves it. */
export interface Route {
  readonly adapter: ProviderAdapter;
  readonly ctx: AdapterContext;
  readonly spec: RouteSpec;
}

/** One call's opened payload: the key and custom headers, and every value the transport must redact. */
export interface Revealed {
  readonly secrets: CallSecrets;
  readonly redact: string[];
}

/** The gateway's shared state and the resolution primitives its helpers all start from. */
export interface GatewayCore {
  readonly profiles: ProfileStore;
  readonly keys: KeyStore;
  readonly clock: Clock;
  readonly limiter: ProfileLimiter;
  readonly ledger: UsageLedger;
  readonly requestLog: RequestLog;
  readonly mock: MockProvider;
  readonly deps: TransportDeps;
  /** The gateway's own timeout overrides, so a local preset's deadlines lay under them. */
  readonly timeoutOverrides: Partial<TransportTimeouts> | undefined;
  readonly roleRoute: (role: TaskRole | undefined, profileId: string | undefined, step?: StepClass) => RoleResolution | undefined;
  readonly roleAllows: (role: TaskRole | undefined, routed: RoleTarget | undefined, step?: StepClass) => boolean;
  readonly assertRoleAllows: (role: TaskRole | undefined, routed: RoleTarget | undefined, step?: StepClass) => void;
  readonly profileFor: (profileId: string | undefined) => ProfileView | undefined;
  readonly targetOf: (profileId: string | undefined) => ProfileView;
  readonly secretsFor: (profile: ProfileView, expectedRevision?: string) => Promise<Revealed>;
  readonly routeOf: (profile: ProfileView, model: string) => Route;
  readonly observer: () => ((event: GatewayTraceEvent) => void) | undefined;
  readonly setObserver: (observe: ((event: GatewayTraceEvent) => void) | undefined) => void;
  /** The open project's confidentiality policy, read before each provider call (§10). */
  readonly confidentiality: () => ConfidentialityPolicy | undefined;
  readonly setConfidentiality: (read: (() => ConfidentialityPolicy | undefined) | undefined) => void;
  readonly nextTraceId: () => number;
}

export function createGatewayCore(options: GatewayOptions): GatewayCore {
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
  let confidentiality = options.confidentiality;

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

  return {
    profiles,
    keys,
    clock,
    limiter,
    ledger,
    requestLog,
    mock,
    deps,
    timeoutOverrides: options.timeouts,
    roleRoute,
    roleAllows,
    assertRoleAllows,
    profileFor,
    targetOf,
    secretsFor,
    routeOf,
    observer: () => observer,
    setObserver: (observe) => {
      observer = observe;
    },
    confidentiality: () => confidentiality?.(),
    setConfidentiality: (read) => {
      confidentiality = read;
    },
    nextTraceId: () => ++calls,
  };
}
