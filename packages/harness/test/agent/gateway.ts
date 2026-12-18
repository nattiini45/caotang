/**
 * A real `Gateway` over in-memory stores, with a mock profile active and the given scripts answering.
 * It is the gateway the product uses for a mock profile (provider-gateway §8), so usage lands in the
 * same per-turn ledger the harness reads: nothing here is a stand-in for accounting.
 *
 * `endpointGateway` is the same gateway over real endpoint profiles, with a fetch stub that answers from a queue, so a test can
 * route a role across profiles and read every request that reached a host.
 */

import { vi } from 'vitest';
import {
  createGateway,
  createKeyStore,
  createManualClock,
  createMemoryVaultPort,
  createProfileStore,
  textOf,
  type ChatRequest,
  type FetchLike,
  type Gateway,
  type GatewayOptions,
  type NewProfile,
  type ProfileView,
  type RoleTarget,
} from '@caotang/gateway';
import type { GatewayHooks } from '../../src/agent/eval.js';
import { PLANNER_SYSTEM_PREFIX } from '../../src/index.js';
import { createMockProvider, type MockScript } from '@caotang/gateway/mock';
import { textReply } from './http.js';

export interface MockCaps {
  /** Whether the mock reports native tool calling. Unset keeps the mock's own default. */
  readonly tools?: boolean;
  /** Whether the mock reports image input. */
  readonly vision?: boolean;
  /** Fields of the active mock profile: its output cap or its price. */
  readonly profile?: Partial<NewProfile>;
  /** Where every request the gateway is asked to complete is recorded, in order. */
  readonly seen?: ChatRequest[];
}

export async function mockGateway(scripts: readonly MockScript[], hooks?: GatewayHooks, caps: MockCaps = {}): Promise<Gateway> {
  const clock = hooks?.clock ?? createManualClock(0);
  const keys = createKeyStore(createMemoryVaultPort());
  // Both traced and untraced reports name the profile, so their fixture identities must match.
  let profileId = 0;
  const profiles = createProfileStore({ keys, randomBytes: (n: number) => new Uint8Array(n).fill(profileId++) });
  await profiles.create({ name: 'Mock', kind: 'mock', isActive: true, ...caps.profile } as NewProfile);
  const gateway = createGateway({
    profiles,
    keys,
    clock,
    mock: createMockProvider({
      scripts: [...scripts],
      ...(caps.tools === undefined ? {} : { capsTools: caps.tools }),
      ...(caps.vision === undefined ? {} : { capsVision: caps.vision }),
    }),
    ...(hooks === undefined ? {} : { observe: hooks.observe }),
  });
  return caps.seen === undefined ? gateway : recorded(gateway, caps.seen);
}

/** The gateway, with every request it is asked to complete recorded in `seen`, in order. */
export function recorded<G extends Pick<Gateway, 'complete'>>(gateway: G, seen: ChatRequest[]): G {
  return {
    ...gateway,
    complete: (...args: Parameters<Gateway['complete']>) => {
      seen.push(args[0]);
      return gateway.complete(...args);
    },
  };
}

/** A request on the native wire: the planner's system message, with tools declared (which is how the wire tells itself apart from JSON mode). */
export function isNativePlanner(req: ChatRequest): boolean {
  const first = req.messages[0];
  return (req.tools?.length ?? 0) > 0 && first?.role === 'system' && textOf(first.content).startsWith(PLANNER_SYSTEM_PREFIX);
}

/** No retry: a failed attempt moves on (or fails) at once, so a test's queue of replies is read in order. */
export const NO_RETRY = { maxRetries: 0, delaysMs: [0], jitter: 0 } as const;

/** One request that reached a profile: its URL, the host it went to, and its parsed body. */
export interface SentRequest {
  readonly url: string;
  readonly host: string;
  readonly body: Record<string, unknown>;
}

export interface EndpointGatewayOptions {
  /** The profiles to create, in order. */
  readonly profiles: readonly NewProfile[];
  /** The replies of the chat requests, in order. */
  readonly replies?: (() => Response)[];
  /** The reply once `replies` has run out. Default: "Done." */
  readonly otherwise?: () => Response;
  /** The role routes, given the created profiles. */
  readonly roles?: (views: readonly ProfileView[]) => GatewayOptions['roles'];
  readonly retry?: GatewayOptions['retry'];
  readonly observe?: GatewayOptions['observe'];
  /** The provider a mock profile among `profiles` answers from. */
  readonly mock?: GatewayOptions['mock'];
  /** The models a GET lists. Unset: the stub answers every request as a chat request. */
  readonly listing?: readonly Record<string, unknown>[];
  /** Told the index of each request as it is sent, before it is answered. */
  readonly onCall?: (index: number) => void;
}

export interface EndpointGateway {
  readonly gateway: Gateway;
  readonly views: readonly ProfileView[];
  /** Every chat request that reached a profile, in order. */
  readonly calls: SentRequest[];
  /** Every request the gateway traced, in order, as the gateway saw it. */
  readonly requests: ChatRequest[];
  readonly fetch: ReturnType<typeof vi.fn<FetchLike>>;
}

/** A real gateway over endpoint profiles in an in-memory store, with a fetch stub that records each request and answers from `replies`. */
export async function endpointGateway(options: EndpointGatewayOptions): Promise<EndpointGateway> {
  const keys = createKeyStore(createMemoryVaultPort());
  const profiles = createProfileStore({ keys });
  const calls: SentRequest[] = [];
  const requests: ChatRequest[] = [];
  const replies = options.replies ?? [];
  const { listing } = options;
  const fetch = vi.fn<FetchLike>(async (url, init) => {
    if (listing !== undefined && init.method === 'GET') {
      return new Response(JSON.stringify({ data: [...listing] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    calls.push({ url: String(url), host: new URL(String(url)).host, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    options.onCall?.(calls.length - 1);
    return (replies.shift() ?? options.otherwise ?? (() => textReply('Done.')))();
  });
  const views: ProfileView[] = [];
  for (const profile of options.profiles) views.push(await profiles.create(profile));
  const roles = options.roles?.(views);
  const gateway = createGateway({
    profiles,
    keys,
    clock: createManualClock(0),
    fetch,
    ...(options.retry === undefined ? {} : { retry: options.retry }),
    ...(roles === undefined ? {} : { roles }),
    observe: (event) => {
      if (event.type === 'request') requests.push(event.req);
      options.observe?.(event);
    },
    ...(options.mock === undefined ? {} : { mock: options.mock }),
  });
  return { gateway, views, calls, requests, fetch };
}

/** A generic endpoint profile on a host of its own, its model named after it. */
export function endpointProfile(name: string, host: string, fields: Partial<NewProfile> = {}): NewProfile {
  return { name, kind: 'endpoint', preset: 'generic', baseUrl: `https://${host}/v1`, apiKey: 'test-key', defaultModel: `${name}-model`, ...fields } as NewProfile;
}

/** What the chat role resolves to. */
export interface ChatRoute {
  readonly profileId: string;
  readonly model?: string;
  readonly fallbacks?: readonly RoleTarget[];
}

export interface FallbackRoute extends EndpointGateway {
  readonly primary: ProfileView;
  readonly fallback: ProfileView;
  /** Replaces the chat role's route, the way editing the role's settings would while a turn runs. */
  setRoute(next: ChatRoute): void;
  /** The hosts the requests went to, in order. */
  hosts(): string[];
}

export interface FallbackRouteOptions extends Omit<EndpointGatewayOptions, 'profiles' | 'roles' | 'onCall'> {
  /** Told the index of each request, and the route, as the request is sent. */
  readonly onCall?: (index: number, route: FallbackRoute) => void;
}

/** A gateway whose chat role is `primary` with `fallback` behind it, with no retry, over two endpoint profiles. */
export async function fallbackRoute(primary: NewProfile, fallback: NewProfile, options: FallbackRouteOptions = {}): Promise<FallbackRoute> {
  let current: ChatRoute | undefined;
  const { onCall, ...rest } = options;
  const endpoint = await endpointGateway({
    retry: NO_RETRY,
    ...rest,
    profiles: [primary, fallback],
    // A request is sent only once the route below exists.
    onCall: (index) => onCall?.(index, route),
    roles: (views) => {
      const [first, second] = views as readonly [ProfileView, ProfileView];
      current = { profileId: first.id, model: first.defaultModel, fallbacks: [{ profileId: second.id }] };
      return { resolve: (role) => (role === 'chat' ? current : undefined), allowed: () => [first.id, second.id] };
    },
  });
  const [first, second] = endpoint.views as readonly [ProfileView, ProfileView];
  const route: FallbackRoute = {
    ...endpoint,
    primary: first,
    fallback: second,
    setRoute: (next) => {
      current = next;
    },
    hosts: () => endpoint.calls.map((call) => call.host),
  };
  return route;
}
