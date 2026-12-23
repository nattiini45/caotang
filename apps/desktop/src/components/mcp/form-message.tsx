/**
 * The MCP section's inline feedback (McpSection.tsx): `FormMessage` is the alert/status paragraph every MCP card uses for the
 * outcome of an action, and `outcomeMessage` turns what the client returned (a refusal, or a server's health) into that
 * message, so a connect that did not come up never reads "Connected." (extensibility §3.2).
 */
/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
import { t } from '@lingui/core/macro';
import type { ReactNode } from 'react';
import type { McpServerHealth } from '@caotang/mcp-client';

export function FormMessage({ message }: { message: { readonly text: string; readonly tone: 'info' | 'error' } | null }): ReactNode {
  if (message === null) return null;
  return (
    <p className={`form-message is-${message.tone}`} role={message.tone === 'error' ? 'alert' : 'status'}>
      {message.text}
    </p>
  );
}

/** A client action's outcome when it is a `Result`, so a refused one can be shown in words. */
function isFailure(outcome: unknown): outcome is { ok: false; error: string } {
  return typeof outcome === 'object' && outcome !== null && (outcome as { ok?: unknown }).ok === false;
}

/** A server's health, as connect and refresh return it. */
function isHealth(outcome: unknown): outcome is McpServerHealth {
  return typeof outcome === 'object' && outcome !== null && 'state' in outcome && 'key' in outcome;
}

/**
 * What a card says after an action. A refused action says why. A connection that did not come up is a failure as well: its
 * health is `failed` with the reason, and the card shows that reason, never "Connected." (extensibility §3.2).
 */
export function outcomeMessage(outcome: unknown, done: string | undefined): { text: string; tone: 'info' | 'error' } | null {
  if (isFailure(outcome)) return { text: outcome.error, tone: 'error' };
  if (isHealth(outcome) && outcome.state === 'failed') return null;
  if (isHealth(outcome) && outcome.state === 'configured') return { text: outcome.detail ?? t`The server is not connected.`, tone: 'error' };
  return done === undefined ? null : { text: done, tone: 'info' };
}
