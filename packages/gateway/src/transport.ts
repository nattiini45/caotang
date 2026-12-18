/**
 * The HTTP transport — [provider-gateway.md §3–§4](docs/architecture/provider-gateway.md).
 *
 * This is the only file that calls `fetch`, which is the spec's rule that the gateway
 * "is the only module that makes network calls" made structural. Every request passes
 * `assertEgress` first, so a request for any other origin is refused before a socket
 * opens. Every redirect is refused rather than followed, because a followed POST would
 * carry the manuscript to wherever the redirect points.
 *
 * Timing has three phases, and each is a deadline measured on the injected clock:
 *  - **connect**: until headers arrive, 10s after the attempt starts;
 *  - **first token**: until the first output, 30s after the attempt starts;
 *  - **idle**: between chunks once output has started, 60s;
 * with the whole request capped at 5 minutes, across retries. A call may carry its own
 * deadlines (`CallSpec.timeouts`): a model server on this computer loads its model first.
 *
 * Retry is allowed only while nothing has been delivered to the caller. Once a single
 * delta has been yielded, a failure is final, because a second attempt would repeat
 * text the caller already holds.
 */

import { tokensForChars } from '@caotang/codex';
import type { Clock } from './clock.js';
import { abortError, EgressDeniedError, ProviderError, providerError, providerRefs } from './errors.js';
import { backoffMs, isRetryable, parseRetryAfter, type RetryPolicy, type TransportTimeouts } from './retry.js';
import type { RequestLog, RequestLogEntry, RequestOutcome } from './request-log.js';
import { createSseParser, type SseEvent } from './sse.js';
import { CallerCancelled, DeadlineReached, guard, sleep } from './timing.js';
import { supportsTargetAddressSpace, type LocalHint } from './local.js';
import { abandon, clean, describe, discard, localFailure, networkError, protocolError, statusError } from './transport-errors.js';
import type { StreamParser } from './adapters/types.js';
import type { ChatChunk, FinishReason, ReasoningBlock, ToolCall, Usage } from './types.js';

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface TransportDeps {
  readonly fetch: FetchLike;
  readonly clock: Clock;
  readonly random: () => number;
  readonly timeouts: TransportTimeouts;
  readonly retry: RetryPolicy;
  readonly log: RequestLog;
  /**
   * The egress pin: the origin of the profile a request resolved to, read live from
   * the store. A request may only reach its own profile's origin — the key enters
   * the headers and the URL is checked before a socket opens, so a key can never
   * travel to an origin it was not entered for.
   */
  readonly profileOrigin: (profileId: string) => string | undefined;
  /** Whether `fetch` takes `targetAddressSpace`. Defaults to detecting it; tests say so. */
  readonly supportsAddressSpace?: () => boolean;
  /** The browser's `loopback-network` permission state, to tell a denial from a refused connection. Defaults to asking the browser. */
  readonly loopbackPermission?: () => Promise<string | undefined>;
}

/** One logical call: everything a request needs, with the secrets attached for this call only. */
export interface CallSpec {
  readonly profileId: string;
  readonly model: string;
  /** the host, for messages a person reads */
  readonly host: string;
  /** the normalised base, for the endpoint message */
  readonly baseUrl: string;
  /** the route's endpoint path — the adapter chooses it, per model where routes differ */
  readonly path: string;
  readonly url: string;
  readonly method: 'GET' | 'POST';
  readonly accept: string;
  readonly body?: string;
  /** The output cap the body carries (`max_tokens` after any raise for thinking), recorded on the request log line. */
  readonly maxTokens?: number;
  /** The request headers the adapter built — auth, protocol versions, preset extras. */
  readonly headers: Record<string, string>;
  /** Every secret value in `headers` (key, custom header values). Scrubbed from excerpts; never stored on an error or a log entry. */
  readonly secrets: readonly string[];
  readonly privatePayload?: true;
  /**
   * A factory for the stream dialect, for calls that read SSE (`streamChat`). A parser holds
   * the route's per-stream state — an open tool call and its arguments — so every attempt
   * builds its own: a retry starts from nothing, not from the dropped attempt's state.
   */
  readonly createParser?: () => StreamParser;
  /** the prompt's estimated size, the fallback when a provider sends no usage */
  readonly promptTokens: number;
  readonly signal?: AbortSignal;
  readonly beforeAttempt?: () => Promise<void>;
  readonly beforeSend?: () => void;
  readonly onRateLimit?: (delayMs: number) => void;
  /** Declares the target a local-network-aware browser should expect (Chrome's Local Network Access). Sent only where fetch supports it. */
  readonly addressSpace?: 'loopback';
  /** Deadlines for this call, over the transport's own. */
  readonly timeouts?: Partial<TransportTimeouts>;
  /** Set for a model server on this computer: a failed call is explained with the preset's own fix. */
  readonly local?: LocalHint;
  /** Told of each attempt as it is logged, with the line the request log gets. The gateway's trace observer listens here; it must not throw. */
  readonly onAttempt?: (entry: RequestLogEntry) => void;
}

/** Counts attempts and records the usage the ledger should see, whatever the outcome. */
export interface StreamStats {
  attempts: number;
  usage: Usage | undefined;
  /** Whether `usage` is what the provider reported or the `ceil(chars/4)` estimate used when it reported none. Set with `usage`. */
  usageSource?: 'provider' | 'estimate';
}

/**
 * Shared across attempts, so a retry knows whether anything has reached the caller yet.
 * A retry only happens while `sawDelta` is false, and the delivered text and the flag are
 * set together, so a retried attempt starts with nothing delivered either.
 */
interface StreamState {
  delivered: string;
  reasoningChars: number;
  sawDelta: boolean;
}

interface Deadline {
  readonly attemptStart: number;
  readonly totalAt: number;
}

interface Limit {
  readonly ms: number;
  /** what to tell the person if this limit is the one that fires */
  readonly reason: string;
}

interface WireAccumulator {
  done: boolean;
  /**
   * Set by the first parsed event, whether or not it carries text. The first-token deadline
   * is about a provider that has gone silent, and a reasoning model streaming its thinking
   * is not silent, so the deadline ends at the first event and not the first visible token.
   */
  alive: boolean;
  finish: FinishReason | undefined;
  usage: Usage | undefined;
}

interface StreamOutcome {
  readonly finish: FinishReason;
  readonly usage: Usage | undefined;
  /** The assembled tool calls and replay blocks the adapter collected across the stream. */
  readonly terminal: { toolCalls?: readonly ToolCall[]; reasoning?: readonly ReasoningBlock[] };
}

/** How much of a successful body is kept, so a protocol excerpt can show what arrived. */
const HEAD_LIMIT = 2_048;
const REJECTS_RESPONSE_FORMAT = /response_format|json_object|json_schema/i;
const ZERO: Usage = { promptTokens: 0, completionTokens: 0 };

function seconds(ms: number): string {
  return `${Math.round(ms / 1000)}s`;
}

/** Appends `text` to the kept head of a body, up to `HEAD_LIMIT`, and no further. */
function keepHead(head: string, text: string): string {
  return head.length >= HEAD_LIMIT ? head : head + text.slice(0, HEAD_LIMIT - head.length);
}

/** The deadlines one call runs under: the transport's, with the call's own laid over them. */
function scoped(deps: TransportDeps, spec: CallSpec): TransportDeps {
  return spec.timeouts === undefined ? deps : { ...deps, timeouts: { ...deps.timeouts, ...spec.timeouts } };
}

/** The whole-request limit's reason, when it is the one that fires. */
function overTotal(deps: TransportDeps): string {
  return `request exceeded ${Math.round(deps.timeouts.totalMs / 60_000)} minutes`;
}

/**
 * The limit for one phase, capped by the whole-request deadline. When the cap is what
 * fires, the reason says so, because "request exceeded 5 minutes" is the true cause and
 * "no first token within 30s" would be a lie.
 */
function limitAt(deps: TransportDeps, deadline: Deadline, phaseEnd: number, phaseReason: string): Limit {
  const now = deps.clock.now();
  if (phaseEnd <= deadline.totalAt) return { ms: phaseEnd - now, reason: phaseReason };
  return { ms: deadline.totalAt - now, reason: overTotal(deps) };
}

/**
 * The egress guard. A request whose origin is not the origin of the profile it resolved
 * to is refused — the pin is the resolved profile, so one profile's key can never ride
 * to another profile's endpoint. Checked in the transport, before a socket opens, and
 * in the gateway before any key is decrypted, so a refused request never touches key
 * material.
 */
export function assertEgress(deps: TransportDeps, url: string, profileId: string): void {
  const requested = new URL(url).origin;
  const allowed = deps.profileOrigin(profileId);
  if (allowed === undefined) {
    throw new EgressDeniedError(`Refused a request to ${requested}: the profile has no endpoint to pin to.`);
  }
  if (requested !== allowed) {
    throw new EgressDeniedError(
      `Refused a request to ${requested}: only the profile's own endpoint (${allowed}) may be contacted.`,
    );
  }
}

function logAttempt(
  deps: TransportDeps,
  spec: CallSpec,
  attempt: number,
  outcome: RequestOutcome,
  extra: { status?: number; error?: unknown } = {},
): void {
  const error = extra.error instanceof ProviderError ? extra.error : undefined;
  const status = extra.status ?? error?.status;
  const entry: RequestLogEntry = {
    at: deps.clock.now(),
    profileId: spec.profileId,
    model: spec.model,
    attempt,
    url: spec.url,
    ...(spec.maxTokens === undefined ? {} : { maxTokens: spec.maxTokens }),
    outcome,
    ...(status !== undefined ? { status } : {}),
    ...(error !== undefined ? { errorKind: error.kind } : {}),
    ...(error?.detail !== undefined && spec.privatePayload !== true ? { note: error.detail } : {}),
  };
  deps.log.append(entry);
  spec.onAttempt?.(entry);
}

/** Maps a failed attempt to the outcome the log should record for it. */
function outcomeOf(err: unknown): RequestOutcome {
  if (err instanceof EgressDeniedError) return 'refused';
  if (err instanceof CallerCancelled) return 'cancelled';
  return 'failed';
}

/** A fetch that rejected: a local server's own fix when the preset names one, else the network failure. */
async function rejected(deps: TransportDeps, spec: CallSpec, err: unknown): Promise<ProviderError> {
  return (await localFailure(deps, spec, err)) ?? networkError(spec, describe(err), true);
}

/** Maps a read that threw under the clock: a caller cancel is rethrown as itself, a missed deadline is the call's timeout, and anything else is a network failure. */
function throwReadFailure(spec: CallSpec, err: unknown, reason: string): never {
  if (err instanceof CallerCancelled) throw err;
  if (err instanceof DeadlineReached) throw networkError(spec, reason, false, true);
  throw networkError(spec, describe(err));
}

/**
 * One connection attempt: egress check, fetch, the connect deadline, and the status
 * mapping. Returns the response only for a 2xx. Everything else throws.
 */
async function connect(deps: TransportDeps, spec: CallSpec, deadline: Deadline, controller: AbortController, onRateLimit?: (response: Response) => void): Promise<Response> {
  assertEgress(deps, spec.url, spec.profileId);

  const headers: Record<string, string> = { accept: spec.accept, ...spec.headers };
  if (spec.body !== undefined && headers['content-type'] === undefined) headers['content-type'] = 'application/json';

  let pending: Promise<Response>;
  try {
    pending = deps.fetch(spec.url, {
      method: spec.method,
      headers,
      body: spec.body,
      redirect: 'manual',
      signal: controller.signal,
      ...(spec.addressSpace !== undefined && (deps.supportsAddressSpace ?? supportsTargetAddressSpace)()
        ? { targetAddressSpace: spec.addressSpace }
        : {}),
    });
  } catch (err) {
    // A fetch that throws rather than rejecting is still a failure to reach the provider.
    throw await rejected(deps, spec, err);
  }
  const limit = limitAt(
    deps,
    deadline,
    deadline.attemptStart + deps.timeouts.connectMs,
    `no response within ${seconds(deps.timeouts.connectMs)}`,
  );

  let response: Response;
  try {
    response = await guard(pending, limit.ms, deps.clock, spec.signal, () => abandon(controller, pending));
  } catch (err) {
    if (err instanceof DeadlineReached) throw networkError(spec, limit.reason, false, true);
    if (err instanceof CallerCancelled) throw err;
    throw await rejected(deps, spec, err);
  }

  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    await discard(response);
    throw new EgressDeniedError(
      `${spec.host} redirected the request. Caotang does not follow redirects, so set the base URL to the final address in Settings.`,
    );
  }
  if (response.status === 429) onRateLimit?.(response);
  if (!response.ok) throw await statusError(deps, spec, response);
  return response;
}

/** The wait before the next attempt: the provider's `Retry-After` if it sent one, else the backoff. */
function retryWait(deps: TransportDeps, err: ProviderError, retries: number, totalAt: number, selectedBackoff?: number): number | undefined {
  if (!isRetryable(err) || retries >= deps.retry.maxRetries) return undefined;
  const wait = err.retryAfterMs ?? selectedBackoff ?? backoffMs(retries, deps.random, deps.retry);
  return deps.clock.now() + wait < totalAt ? wait : undefined;
}

/** One connected attempt, as a call's reader gets it. */
interface Attempt {
  readonly deps: TransportDeps;
  readonly response: Response;
  readonly deadline: Deadline;
  /** Logs the attempt as answered. The reader calls it once it holds the whole answer, before it hands the end over. */
  ok(): void;
}

/** What differs between a streamed call and a call read whole; the attempts, the deadlines and the retries do not. */
interface AttemptPlan<Y, T> {
  /** Reads a connected attempt: a stream yields as it reads, a value call reads its answer whole. */
  read(attempt: Attempt): AsyncGenerator<Y, T, undefined> | Promise<T>;
  /** A 429 paces the profile (`spec.onRateLimit`), and its delay stands in for the backoff. */
  readonly paced: boolean;
  /** A cancelled attempt is written to the request log. */
  readonly logsCancel: boolean;
  /** Told as each attempt starts. */
  started?(): void;
  /** Told of every failed attempt, before the retry decision. */
  failed?(): void;
  /** Whether a failure may still be retried; absent means always (nothing of a value call reaches the caller early). */
  retryable?(): boolean;
  /** Turns a failed attempt into the call's own answer instead of an error; the attempt is logged as answered. */
  recover?(err: ProviderError): T | undefined;
}

/**
 * Runs a call's attempts under the retry and timeout policy. A caller's abort leaves as `CallerCancelled`, which each call
 * turns into its own ending; every other failure is thrown once no retry is left. The controller of the attempt in flight
 * is aborted on the way out, so a fetch never outlives the call that started it, whichever branch ends it.
 */
async function* attempts<Y, T>(base: TransportDeps, spec: CallSpec, plan: AttemptPlan<Y, T>): AsyncGenerator<Y, T, undefined> {
  const deps = scoped(base, spec);
  const { clock } = deps;
  const totalAt = clock.now() + deps.timeouts.totalMs;
  let controller: AbortController | undefined;
  try {
    for (let attempt = 0; ; attempt += 1) {
      if (spec.beforeAttempt !== undefined) {
        await spec.beforeAttempt();
        if (spec.signal?.aborted === true) throw new CallerCancelled();
      }
      spec.beforeSend?.();
      plan.started?.();
      const deadline: Deadline = { attemptStart: clock.now(), totalAt };
      let status: number | undefined;
      let paceMs: number | undefined;
      controller = new AbortController();
      const pace = (limited: Response): void => {
        status = limited.status;
        paceMs = parseRetryAfter(limited.headers.get('retry-after'), clock.now()) ?? backoffMs(attempt, deps.random, deps.retry);
        spec.onRateLimit?.(paceMs);
      };

      try {
        const response = await connect(deps, spec, deadline, controller, plan.paced ? pace : undefined);
        status = response.status;
        const read = plan.read({ deps, response, deadline, ok: () => logAttempt(deps, spec, attempt, 'ok', { status }) });
        return read instanceof Promise ? await read : yield* read;
      } catch (err) {
        if (err instanceof CallerCancelled) {
          if (plan.logsCancel) logAttempt(deps, spec, attempt, 'cancelled', { status });
          throw err;
        }
        if (err instanceof ProviderError) {
          const recovered = plan.recover?.(err);
          if (recovered !== undefined) {
            logAttempt(deps, spec, attempt, 'ok', { status: err.status, error: err });
            return recovered;
          }
        }
        plan.failed?.();
        const wait = err instanceof ProviderError && (plan.retryable?.() ?? true) ? retryWait(deps, err, attempt, totalAt, paceMs) : undefined;
        if (wait === undefined) {
          logAttempt(deps, spec, attempt, outcomeOf(err), { status, error: err });
          throw err;
        }
        logAttempt(deps, spec, attempt, 'retrying', { status, error: err });
        await sleep(wait, clock, spec.signal);
      }
    }
  } finally {
    controller?.abort();
  }
}

/** Runs a value call's attempts and returns the value it read, mapping a caller's cancel to the value call's abort error. */
async function valueCall<T>(base: TransportDeps, spec: CallSpec, plan: AttemptPlan<never, T>): Promise<T> {
  const run = attempts<never, T>(base, spec, plan);
  try {
    return (await run.next()).value;
  } catch (err) {
    throw err instanceof CallerCancelled ? abortError() : err;
  }
}

function* chunksOf(
  spec: CallSpec,
  parser: StreamParser | undefined,
  events: readonly SseEvent[],
  acc: WireAccumulator,
  state: StreamState,
): Generator<ChatChunk, void, undefined> {
  if (parser === undefined) throw protocolError(spec, 'no stream parser for this call');
  for (const ev of events) {
    if (acc.done) return;
    for (const piece of parser.push(ev)) {
      if (piece.malformed !== undefined) throw protocolError(spec, piece.malformed);
      if (piece.error !== undefined) {
        const detail = clean(piece.error, spec);
        throw providerError('provider', providerRefs.providerStream(spec.host, detail), { detail });
      }
      if (piece.usage !== undefined) acc.usage = piece.usage;
      if (piece.finish !== undefined) acc.finish = piece.finish;
      if (piece.done === true) acc.done = true;
      if (piece.text !== undefined && piece.text !== '') {
        state.delivered += piece.text;
        state.sawDelta = true;
        yield { delta: piece.text };
      }
      if (piece.reasoning !== undefined && piece.reasoning !== '') {
        state.reasoningChars += piece.reasoning.length;
        // Reasoning is delivered too: a retry after it would duplicate the Thinking block.
        state.sawDelta = true;
        yield { reasoningDelta: piece.reasoning };
      }
    }
    // A parsed event — even a keep-alive like Anthropic's `ping` — means the provider is talking.
    acc.alive = true;
    if (acc.done) return;
  }
}

/**
 * Reads the SSE body, yielding each delta as it arrives. The stream ends at `[DONE]`,
 * at end of body, or, once a finish reason has been seen, at the idle deadline (some
 * providers keep the connection open after the answer is complete).
 */
async function* readStream(
  deps: TransportDeps,
  spec: CallSpec,
  response: Response,
  deadline: Deadline,
  state: StreamState,
): AsyncGenerator<ChatChunk, StreamOutcome, undefined> {
  const { clock } = deps;
  if (response.body === null) throw protocolError(spec, 'the response had no body');

  // The adapter's parser for this attempt. It is built here, not once per call, because a
  // parser carries the stream's own state: a retried attempt must not inherit the tool call
  // the dropped attempt had already started. It is built before a reader locks the body,
  // and a factory that throws releases the body and fails as a protocol error, so it can
  // neither strand the response nor escape the ProviderError contract.
  let parser: StreamParser | undefined;
  try {
    parser = spec.createParser?.();
  } catch (err) {
    void response.body.cancel().catch(() => undefined);
    throw protocolError(spec, describe(err));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const sse = createSseParser();
  const acc: WireAccumulator = { done: false, alive: false, finish: undefined, usage: undefined };
  // The start of what the body said, kept for the excerpt if no event ever parses.
  let head = '';

  try {
    for (;;) {
      // Before the provider has said anything, the first-token window applies. After it,
      // the gap between events is what counts.
      const limit = acc.alive
        ? limitAt(deps, deadline, clock.now() + deps.timeouts.idleMs, `stream idle for ${seconds(deps.timeouts.idleMs)}`)
        : limitAt(
            deps,
            deadline,
            deadline.attemptStart + deps.timeouts.firstTokenMs,
            `no first token within ${seconds(deps.timeouts.firstTokenMs)}`,
          );

      let read: ReadableStreamReadResult<Uint8Array>;
      try {
        read = await guard(reader.read(), limit.ms, clock, spec.signal);
      } catch (err) {
        // The provider finished and then went quiet. The answer is whole, so end it.
        if (err instanceof DeadlineReached && acc.finish !== undefined) break;
        throwReadFailure(spec, err, limit.reason);
      }

      const text = read.done ? decoder.decode() : decoder.decode(read.value, { stream: true });
      head = keepHead(head, text);
      const events = read.done ? [...sse.push(text), ...sse.end()] : sse.push(text);
      for (const chunk of chunksOf(spec, parser, events, acc, state)) yield chunk;
      if (read.done || acc.done) break;
    }
  } finally {
    void reader.cancel().catch(() => undefined);
  }

  // The body closed without [DONE] and without a finish reason: the answer is cut short.
  if (!acc.done && acc.finish === undefined) {
    // No event ever parsed, so this was never a stream: a plain completion from a server that
    // ignored `stream: true`, or a proxy's page. Asking again gets the same answer, so it is one
    // protocol failure with no retry, not a network failure to repeat.
    if (!acc.alive) throw protocolError(spec, head.trim() === '' ? 'the response was empty' : head);
    throw networkError(spec, 'the stream ended before the response finished');
  }
  return { finish: acc.finish ?? 'stop', usage: acc.usage, terminal: parser?.finish() ?? {} };
}

/**
 * A streaming chat call, with the whole retry and timeout policy.
 *
 * The contract for the caller is: yields deltas as they arrive, then exactly one
 * terminal chunk carrying `finishReason` and `usage`. A caller abort is not thrown. It
 * becomes a terminal `finishReason: 'error'`, with usage counting the deltas actually
 * delivered (§3: "resolves the iterator with what arrived"). Every other failure is
 * thrown as a `ProviderError`, or as an `EgressDeniedError` for a refused request.
 */
export async function* streamChat(
  base: TransportDeps,
  spec: CallSpec,
  stats: StreamStats,
): AsyncGenerator<ChatChunk, void, undefined> {
  const state: StreamState = { delivered: '', reasoningChars: 0, sawDelta: false };
  const estimate = (): Usage => {
    stats.usage = {
      promptTokens: spec.promptTokens,
      completionTokens: tokensForChars(state.delivered.length + state.reasoningChars),
      ...(state.reasoningChars === 0 ? {} : { reasoningTokens: tokensForChars(state.reasoningChars) }),
    };
    stats.usageSource = 'estimate';
    return stats.usage;
  };

  try {
    yield* attempts(base, spec, {
      paced: true,
      logsCancel: true,
      started: () => {
        stats.attempts += 1;
      },
      failed: estimate,
      // Once output reached the caller, another attempt would repeat it.
      retryable: () => !state.sawDelta,
      async *read({ deps, response, deadline, ok }) {
        const outcome = yield* readStream(deps, spec, response, deadline, state);
        const usage = outcome.usage ?? estimate();
        stats.usage = usage;
        stats.usageSource = outcome.usage === undefined ? 'estimate' : 'provider';
        ok();
        yield { finishReason: outcome.finish, usage, ...outcome.terminal };
      },
    });
  } catch (err) {
    if (!(err instanceof CallerCancelled)) throw err;
    // Cancelled before any attempt started: nothing was sent, so nothing is estimated.
    yield { finishReason: 'error', usage: stats.attempts > 0 ? estimate() : stats.usage ?? ZERO };
  } finally {
    // A consumer that stops reading part-way (`return()` on the iterator) skips every
    // branch above. The provider still generated the deltas that were delivered, so they
    // are counted, as an estimate, rather than dropped from the ledger.
    if (stats.usageSource !== 'provider' && state.sawDelta) estimate();
  }
}

/**
 * A non-streaming GET (the model list), with the same retry and timeout policy. The body
 * is read whole, under the whole-request deadline. Returns the parsed JSON.
 */
export async function requestJson(base: TransportDeps, spec: CallSpec): Promise<unknown> {
  return valueCall(base, spec, {
    paced: false,
    logsCancel: false,
    read: async ({ deps, response, deadline, ok }) => {
      const text = await readWhole(deps, spec, response, deadline);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        throw protocolError(spec, text, true);
      }
      ok();
      return json;
    },
  });
}

/**
 * The body of a non-streaming response, read whole under the request deadline. The body is
 * read through a reader, so the deadline can cancel it the way the streaming path cancels
 * its reader: a `response.text()` that is still pulling cannot be stopped.
 */
async function readWhole(deps: TransportDeps, spec: CallSpec, response: Response, deadline: Deadline): Promise<string> {
  const limit = { ms: deadline.totalAt - deps.clock.now(), reason: overTotal(deps) };
  const body = response.body;
  if (body === null) return '';
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const read = (async () => {
    let text = '';
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      text += decoder.decode(part.value, { stream: true });
    }
    return text + decoder.decode();
  })();
  // When the deadline or the caller wins, nothing awaits `read` any more; its late
  // settling (a cancelled reader) must not surface as an unhandled rejection.
  read.catch(() => undefined);
  try {
    return await guard(read, limit.ms, deps.clock, spec.signal, () => {
      // The deadline won, or the caller hung up: stop pulling the body.
      void reader.cancel().catch(() => undefined);
    });
  } catch (err) {
    throwReadFailure(spec, err, limit.reason);
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}

/**
 * The §5 probe: one request with `response_format: json_object`, and the answer about
 * whether the endpoint accepted it. An acceptance is a 2xx. A refusal is a 400 or 422
 * whose body names `response_format`. A 400 about anything else, such as a bad model
 * name, is not an answer about the format, so it is thrown and not cached.
 */
export async function probeJsonObject(base: TransportDeps, spec: CallSpec): Promise<boolean> {
  return valueCall(base, spec, {
    paced: false,
    logsCancel: false,
    // The probe asks once: a refusal or a fault is the answer, never a second request.
    retryable: () => false,
    read: async ({ response, ok }) => {
      await discard(response);
      ok();
      return true;
    },
    // A 400 or 422 that names the field is the endpoint refusing it, so the answer is false.
    recover: (err) =>
      err.kind === 'provider' &&
      (err.status === 400 || err.status === 422) &&
      REJECTS_RESPONSE_FORMAT.test(err.detail ?? '')
        ? false
        : undefined,
  });
}
