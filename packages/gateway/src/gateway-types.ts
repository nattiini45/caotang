/**
 * The gateway's own surface — [provider-gateway.md §3](docs/architecture/provider-gateway.md): what `createGateway` takes,
 * what it returns beyond {@link ProviderGateway}, and the trace events its observer is told.
 */

import type { Clock } from './clock.js';
import type { ConfidentialityPolicy } from './confidentiality.js';
import type { KeyStore } from './keys/key-store.js';
import type { UsageLedger } from './ledger.js';
import type { ConcurrencyPolicy } from './limiter.js';
import type { MockProvider } from './mock/mock-provider.js';
import type { ProfileStore } from './profiles.js';
import type { RequestLog, RequestOutcome } from './request-log.js';
import type { RetryPolicy, TransportTimeouts } from './retry.js';
import type { FetchLike } from './transport.js';
import type {
  ChatRequest,
  FallbackReason,
  FinishReason,
  ModelCaps,
  ModelLimits,
  ModelLimitsRequest,
  ProfileView,
  ProviderGateway,
  ReasoningBlock,
  RoleResolution,
  RoleResolver,
  StepClass,
  TaskRole,
  ThinkingLevel,
  ToolCall,
  Usage,
} from './types.js';

export interface Gateway extends ProviderGateway {
  readonly profiles: ProfileStore;
  readonly ledger: UsageLedger;
  readonly requestLog: RequestLog;
  /**
   * The limits and prices of a model, for the caller to fill context-assembly's model config (context-assembly
   * §5). The profile is the one named, else the active one; the model is the one named, else the profile's.
   * Synchronous, so an assembly can call it: it reads what `listModels` last reported for the profile, and
   * takes the documented default for anything that report did not state (see {@link ModelLimits}). With no
   * profile at all it is the defaults, since there is then no request to limit. A `thinking` level adds
   * `thinkingTokens`: the excess the transmitted cap carries over the base cap at that level — the lift
   * implicit thinking earns included — for a cost estimate and a run-limit reservation. Pass the request's
   * own `maxOutputTokens`/`reasoningBudget` in `request` when pricing or reserving a call that sets them,
   * so the excess is the one that call's transmitted cap carries (provider-gateway §3, "Effective output").
   * A `request.role` with no `profileId` routes as `complete` routes it (§6): the limits are the role's
   * profile's, and its model and thinking level fill the ones not named.
   */
  modelLimits(profileId?: string, model?: string, thinking?: ThinkingLevel, request?: ModelLimitsRequest): ModelLimits;
  resolveRequestRoute(request: Pick<ChatRequest, 'role' | 'profileId' | 'model' | 'thinking'> & ModelLimitsRequest): {
    readonly expected: { readonly profileId: string; readonly model: string; readonly stamp: string };
    readonly limits: ModelLimits;
  } | undefined;
  credentialRevision(profileId: string): Promise<string>;
  /**
   * The capability row for a model on a profile's route: whether it takes native
   * tools, images, a JSON-schema response format, and which thinking levels the UI
   * may offer (provider-gateway §5). Absent fields mean "not supported". An endpoint
   * profile answers from the preset registry, or from the generic route's conservative
   * empty row when it has no preset, or one the registry does not know; a mock profile
   * answers with the mock's own row.
   */
  modelCaps(profileId?: string, model?: string): ModelCaps;
  /**
   * §5: asks the endpoint once whether it accepts `response_format: json_object`, and
   * caches the answer on the profile. The settings screen calls this at save time. Until
   * it has run, structured requests carry the schema in a system message and no
   * `response_format`. Returns the answer; a probe that cannot get one from the endpoint
   * rejects and caches nothing. A mock profile answers `true` locally, and a route that
   * cannot carry the field answers `false` without a request; when a request is made, it
   * goes to the profile it is pointed at, on that profile's own origin and key, whether or
   * not it is the active one (§4).
   */
  probeResponseFormat(profileId?: string): Promise<boolean>;
  /**
   * Attaches the trace observer (`GatewayOptions.observe`) from the next call on, or detaches it with `undefined`. A call with no
   * observer gathers nothing: the app detaches it when the writer turns traces off.
   */
  setObserver(observe: ((event: GatewayTraceEvent) => void) | undefined): void;
  /**
   * §10: the open project's confidentiality policy, read before every provider call. The app hands the gateway a
   * reader over the open project's hooks; `undefined` turns the mode off, as a project with no confidentiality hook has.
   */
  setConfidentiality(read: (() => ConfidentialityPolicy | undefined) | undefined): void;
  /**
   * §6's route for a role right now: its primary target and the fallbacks the writer authorised for it, in order. A caller that
   * pins a profile itself reads this to tell a pin that is the role's own primary, which may use the fallbacks, from one that is
   * not, which sends to that profile alone.
   */
  resolveRoleRoute?(role: TaskRole, step?: StepClass): RoleResolution | undefined;
}

/**
 * One provider call's lifecycle, as the in-tab trace sees it (agent-harness §5.2). `id` is the gateway's own counter and joins the
 * events of one call; `req.turnId` and `req.callIndex` join them to the harness's records. Every string in an event has the call's
 * secrets scrubbed before the observer is told, and the events carry no header.
 */
export type GatewayTraceEvent =
  /** The request after role routing, so the resolved profile, model and thinking level are known. */
  | { readonly type: 'request'; readonly id: number; readonly req: ChatRequest; readonly profileId: string; readonly preset?: string; readonly model: string; readonly at: number }
  /**
   * The call that answered took over from the one before it: the previous target refused with a fault another provider may not
   * have (§6). It carries the answering call's own `id`, so it lands in that call's record, between its request and its response.
   */
  | { readonly type: 'fallback'; readonly id: number; readonly from: { readonly profileId: string; readonly model: string }; readonly to: { readonly profileId: string; readonly model: string }; readonly reason: FallbackReason; readonly at: number }
  /**
   * A call ended while it waited for admission (§4), before any key was read or request sent: `cancelled` when the caller aborted,
   * `abandoned` when the caller returned or threw into the iterator. Metadata only: it carries no request text, tool, header or
   * preview, and no `request` or `response` event shares its `id`.
   */
  | { readonly type: 'queued'; readonly id: number; readonly profileId: string; readonly model: string; readonly role?: TaskRole; readonly turnId?: string; readonly callIndex?: number; readonly agentPath?: string; readonly outcome: 'cancelled' | 'abandoned'; readonly waitedMs: number; readonly at: number }
  /** The first delta of text or reasoning reached the caller. */
  | { readonly type: 'first-token'; readonly id: number; readonly at: number }
  /** One attempt ended, with the outcome its request-log line carries. A retry is an attempt of its own. */
  | { readonly type: 'attempt'; readonly id: number; readonly attempt: number; readonly outcome: RequestOutcome; readonly status?: number; readonly errorKind?: string; readonly note?: string; readonly at: number }
  /** The call ended: what it delivered, or why it failed. `usageSource` says whether the usage is the provider's or the local estimate. */
  | {
      readonly type: 'response';
      readonly id: number;
      readonly finishReason: FinishReason;
      readonly content: string;
      readonly reasoningText: string;
      readonly reasoning?: readonly ReasoningBlock[];
      readonly toolCalls?: readonly ToolCall[];
      readonly usage: Usage;
      readonly usageSource: 'provider' | 'estimate';
      readonly attempts: number;
      readonly error?: { readonly kind: string; readonly message: string };
      readonly at: number;
    };

export interface GatewayOptions {
  profiles: ProfileStore;
  keys: KeyStore;
  /** Overrides where a profile's adaptive request limit starts and tops out, and how many successes raise it (tests; there is no setting). */
  concurrency?: { policy?: (profile: ProfileView) => ConcurrencyPolicy; successesPerStep?: number };
  clock?: Clock;
  /** the jitter source; defaults to `Math.random`, and tests pin it */
  random?: () => number;
  /** the network; defaults to `globalThis.fetch`, and tests substitute a scripted one */
  fetch?: FetchLike;
  timeouts?: Partial<TransportTimeouts>;
  retry?: Partial<RetryPolicy>;
  /** Whether `fetch` takes `targetAddressSpace`; defaults to detecting it in the running browser. Tests say so. */
  supportsAddressSpace?: () => boolean;
  /** The browser's `loopback-network` permission state; defaults to asking the browser. Tests say so. */
  loopbackPermission?: () => Promise<string | undefined>;
  ledger?: UsageLedger;
  requestLog?: RequestLog;
  /** the mock used for mock profiles; defaults to the shipped script library */
  mock?: MockProvider;
  /**
   * §6's task-role routing. A request that names a `role` and no `profileId` resolves through this; a request
   * that names neither keeps the active-profile rule. Absent means no routing: roles ride the ledger only.
   */
  roles?: RoleResolver;
  /**
   * Told of each provider call's lifecycle (see {@link GatewayTraceEvent}). It sees bodies, which the request log never holds, so
   * its consumer must keep them in memory only. Display and debugging: whatever it throws is swallowed, and a call behaves the
   * same with or without it. Absent, nothing is gathered.
   */
  observe?: (event: GatewayTraceEvent) => void;
  /** §10: the confidentiality policy to read before each provider call; `setConfidentiality` replaces it. */
  confidentiality?: () => ConfidentialityPolicy | undefined;
}
