/**
 * What a failed attempt is called — [provider-gateway.md §4](docs/architecture/provider-gateway.md): the §4 error for an
 * HTTP status, a dropped or timed-out connection, a reply that is not the route's format, and a model server on this
 * computer the browser could not use. Every excerpt that leaves here is redacted and bounded first.
 */

import type { MessageRef } from '@caotang/i18n';

import { providerError, providerRefs, type ProviderError } from './errors.js';
import { classifyLocalFailure, loopbackPermission, type LocalFailure, type LocalHint } from './local.js';
import { redact } from './redact.js';
import { parseRetryAfter } from './retry.js';
import { CallerCancelled, guard } from './timing.js';
import type { CallSpec, TransportDeps } from './transport.js';

const EXCERPT_LIMIT = 300;
/** How much of an error body is read. Enough for any provider message; not a page dump. */
const ERROR_BODY_LIMIT = 2_048;
const CONTEXT_OVERFLOW = /context[_ ]length|maximum context|context window|too many tokens|reduce the length/i;

export function describe(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: unknown }).cause;
    return cause instanceof Error ? `${err.message}: ${cause.message}` : err.message;
  }
  return String(err);
}

/** Redacts, collapses whitespace, and bounds. Every excerpt that leaves the transport passes through here. */
export function clean(text: string, spec: CallSpec): string {
  if (spec.privatePayload === true) return '';
  return redact(text, spec.secrets).replace(/\s+/g, ' ').trim().slice(0, EXCERPT_LIMIT);
}

export function networkError(spec: CallSpec, reason: string, rejected = false, timedOut = false): ProviderError {
  const detail = clean(reason, spec);
  return providerError('network', providerRefs.network(spec.host, detail), {
    detail,
    ...(rejected ? { rejected } : {}),
    ...(timedOut ? { reason: 'timeout' } : {}),
  });
}

export function protocolError(spec: CallSpec, raw: string, fromProvider = false): ProviderError {
  const excerpt = clean(raw, spec);
  return providerError('protocol', providerRefs.protocol(spec.host, excerpt), { detail: excerpt, ...(fromProvider ? { providerReply: excerpt } : {}) });
}

/** Releases a response body nobody will read. Already closed or errored: there is nothing left to release. */
export async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // nothing to release
  }
}

/** Stops a fetch whose race is lost, and releases a response that still arrives. */
export function abandon(controller: AbortController, pending: Promise<Response>): void {
  controller.abort();
  pending.then(
    (late) => void late.body?.cancel().catch(() => undefined),
    () => undefined,
  );
}

async function readExcerpt(deps: TransportDeps, spec: CallSpec, response: Response): Promise<string> {
  try {
    const text = await guard(response.text(), deps.timeouts.connectMs, deps.clock, spec.signal);
    return text.slice(0, ERROR_BODY_LIMIT);
  } catch (err) {
    if (err instanceof CallerCancelled) throw err;
    await discard(response);
    return '';
  }
}

/**
 * Recognises a context-window refusal in a 400 body and extracts the two numbers the
 * user needs. Providers phrase this differently, so the regexes take what they can and
 * fall back to the local estimate of the prompt.
 */
export function contextOverflow(body: string, estimate: number): { prompt: number; window: number | undefined } | undefined {
  if (!CONTEXT_OVERFLOW.test(body)) return undefined;
  const window = /maximum context length is ([\d,]+)/i.exec(body)?.[1];
  const prompt = /resulted in ([\d,]+) tokens/i.exec(body)?.[1];
  return {
    prompt: prompt === undefined ? estimate : Number(prompt.replace(/,/g, '')),
    window: window === undefined ? undefined : Number(window.replace(/,/g, '')),
  };
}

/** The provider's own words in a JSON error body: `error` as a string, `error.message`, or `message`; else the raw body. */
function replyOf(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return raw;
    const payload = parsed as Record<string, unknown>;
    const error = payload['error'];
    const message = typeof error === 'object' && error !== null ? (error as Record<string, unknown>)['message'] : undefined;
    if (typeof error === 'string') return error;
    if (typeof message === 'string') return message;
    if (typeof payload['message'] === 'string') return payload['message'];
    return raw;
  } catch {
    return raw;
  }
}

/** What a status's error is built from: the call, the response, the raw and cleaned body, and the fields every one carries. */
interface StatusFailure {
  readonly deps: TransportDeps;
  readonly spec: CallSpec;
  readonly response: Response;
  readonly raw: string;
  readonly excerpt: string;
  readonly init: { readonly status: number; readonly providerReply?: string };
}

/**
 * The §4 error for each status it names. An entry that answers undefined, and any status not named, is a `provider` error
 * with the status and the excerpt.
 */
const STATUS_ERRORS: Readonly<Record<number, (failure: StatusFailure) => ProviderError | undefined>> = {
  401: ({ spec, init }) => providerError('auth', providerRefs.auth(spec.host), init),
  403: ({ spec, init }) => providerError('auth', providerRefs.auth(spec.host), init),
  // A local server answers 404 for a model it has not pulled; "no endpoint at ..." would send the writer to the wrong setting.
  404: ({ spec, excerpt, init }) =>
    spec.local !== undefined && excerpt.toLowerCase().includes('model')
      ? undefined
      : providerError('endpoint', providerRefs.endpoint(spec.path, spec.baseUrl), { ...init, detail: excerpt }),
  429: ({ deps, spec, response, excerpt, init }) =>
    providerError('rate_limit', providerRefs.rateLimit(spec.host), {
      ...init,
      detail: excerpt,
      retryAfterMs: parseRetryAfter(response.headers.get('retry-after'), deps.clock.now()),
    }),
  400: ({ spec, raw, excerpt, init }) => {
    const overflow = contextOverflow(raw, spec.promptTokens);
    if (overflow === undefined) return undefined;
    return providerError('context_length', providerRefs.contextLength(overflow.prompt, overflow.window ?? 'unknown'), { ...init, detail: excerpt });
  },
};

/** Turns a non-2xx response into the §4 error for its status. Never copies the key. */
export async function statusError(deps: TransportDeps, spec: CallSpec, response: Response): Promise<ProviderError> {
  const raw = await readExcerpt(deps, spec, response);
  const excerpt = clean(raw, spec);
  const status = response.status;
  const reply = clean(replyOf(raw), spec);
  const failure: StatusFailure = { deps, spec, response, raw, excerpt, init: { status, ...(reply === '' ? {} : { providerReply: reply }) } };
  return (
    STATUS_ERRORS[status]?.(failure) ??
    providerError('provider', providerRefs.provider(spec.host, status, excerpt), { ...failure.init, detail: excerpt })
  );
}

/**
 * True when a request that needs no CORS reaches the server at all: any HTTP answer, however opaque, resolves it. It is a bare
 * GET with no headers, body or credentials, so it carries nothing of the writer's. A no-cors request must follow redirects
 * (the browser refuses `manual` for that mode), which is why this one does, unlike the real call.
 */
async function serverAnswers(deps: TransportDeps, spec: CallSpec): Promise<boolean> {
  const controller = new AbortController();
  try {
    const pending = deps.fetch(spec.url, { method: 'GET', mode: 'no-cors', signal: controller.signal });
    const response = await guard(pending, Math.min(deps.timeouts.connectMs, 5_000), deps.clock, spec.signal, () => abandon(controller, pending));
    void response.body?.cancel().catch(() => undefined);
    return true;
  } catch (err) {
    if (err instanceof CallerCancelled) throw err;
    return false;
  }
}

/** The words for each way a call to a local server fails. */
const LOCAL_REFS: Readonly<Record<LocalFailure, (local: LocalHint, host: string) => MessageRef>> = {
  cors: (local) => providerRefs.localCors(local.product, local.corsFix),
  denied: (local) => providerRefs.localDenied(local.product),
  refused: (local, host) => providerRefs.localRefused(local.product, host),
};

/**
 * A rejected fetch to a model server on this computer, explained. A browser reports a CORS refusal, a refused
 * connection and a Local Network Access denial identically, so an opaque failure is told apart by asking whether the
 * server answers a request that needs no CORS (it does: the browser blocked the real one), and failing that, whether the
 * browser's loopback permission was denied. None of these changes on a second try, so none is retried.
 */
export async function localFailure(deps: TransportDeps, spec: CallSpec, err: unknown): Promise<ProviderError | undefined> {
  const { local } = spec;
  if (local === undefined) return undefined;
  const found = classifyLocalFailure(err);
  if (found === undefined) return undefined;
  let kind: LocalFailure;
  if (found !== 'opaque') kind = found;
  else if (await serverAnswers(deps, spec)) kind = 'cors';
  else kind = (await (deps.loopbackPermission ?? loopbackPermission)()) === 'denied' ? 'denied' : 'refused';
  return providerError('network', LOCAL_REFS[kind](local, spec.host), { detail: clean(describe(err), spec), permanent: true });
}
