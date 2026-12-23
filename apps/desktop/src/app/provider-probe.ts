import { ProviderError } from '@caotang/gateway';

import { renderRef, titleValues } from '../i18n/render-ref.js';

export interface ProbeFailure {
  readonly cause: 'auth' | 'models' | 'network' | 'timeout' | 'unreadable' | 'rate-limit' | 'provider' | 'unknown';
  readonly providerReply?: string;
  readonly guidance?: string;
}

/** The gateway's own fixed text in the interface language: the ref the throw site carried, else its English message. */
export function gatewayText(error: { readonly message: string; readonly messageRef?: Parameters<typeof renderRef>[0] }): string {
  return error.messageRef === undefined ? error.message : renderRef(error.messageRef, { userValues: titleValues(error.messageRef) });
}

type Cause = ProbeFailure['cause'];

/** The cause a gateway failure is reported as; a network failure reads its reason first. */
const CAUSE_OF_KIND = {
  auth: 'auth',
  endpoint: 'models',
  protocol: 'models',
  network: 'network',
  rate_limit: 'rate-limit',
  provider: 'provider',
  context_length: 'provider',
} as const satisfies Record<ProviderError['kind'], Cause>;

const NETWORK_CAUSE = { timeout: 'timeout', 'model-list-unreadable': 'unreadable' } as const satisfies Record<NonNullable<ProviderError['reason']>, Cause>;

export function probeFailureOf(error: unknown): ProbeFailure {
  if (!(error instanceof ProviderError)) return { cause: 'unknown' };
  const cause = error.kind === 'network' ? (error.reason === undefined ? 'network' : NETWORK_CAUSE[error.reason]) : CAUSE_OF_KIND[error.kind];
  return {
    cause,
    ...(error.providerReply === undefined ? {} : { providerReply: error.providerReply }),
    ...(error.kind === 'network' && error.permanent ? { guidance: gatewayText(error) } : {}),
  };
}
