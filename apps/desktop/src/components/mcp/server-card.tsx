/**
 * One configured server's card (McpSection.tsx): its health and detail, the connect/check/disable/disconnect/remove actions,
 * the trust switch, the tool-list review when one is pending, the tool rows, the catalog and the sign-in line. Everything the
 * card shows is read from the client after each action, and `onChanged` asks the section to refresh as well.
 */
/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
import { accessibleText } from '../../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useState, type ReactNode } from 'react';
import type { McpServerConfig, McpServerHealth } from '@caotang/mcp-client';

import type { McpApp } from '../../app/mcp.js';
import { mcpServerView, stateLabel } from '../../app/mcp-model.js';
import { stdioStatusOf, subscribeStdioStatus, type StdioProcessStatus } from '../../app/native-stdio.js';
import { CatalogRows } from '../McpCatalog.js';
import { AuthLine } from './auth-line.js';
import { FormMessage, outcomeMessage } from './form-message.js';
import { ReviewPanel } from './review-panel.js';
import { ToolRows } from './tool-rows.js';

/**
 * The connect/refresh actions a card offers, by the server's health: a server that is not connected yet, or whose last
 * connection failed, is connected; one already connected is checked again.
 */
const CONNECTABLE: ReadonlySet<McpServerHealth['state']> = new Set(['configured', 'failed', 'connecting']);

export function ServerCard({ mcp, server, onChanged }: { mcp: McpApp; server: McpServerConfig; onChanged: () => void }): ReactNode {
  useLingui();
  const client = mcp.client;
  const health: McpServerHealth = client.healthOf(server.key) ?? { key: server.key, state: 'configured' };
  const view = mcpServerView(server, health, client.review(server.key));
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [actionBusy, setBusy] = useState(false);
  const busy = actionBusy || health.state === 'connecting';
  const [trustTarget, setTrustTarget] = useState<boolean | null>(null);
  const [local, setLocal] = useState<StdioProcessStatus | undefined>(() => (server.transport === 'stdio' ? stdioStatusOf(server.key) : undefined));

  useEffect(() => {
    if (server.transport !== 'stdio') return;
    return subscribeStdioStatus((status) => {
      if (status.serverKey === server.key) setLocal(status);
    });
  }, [server.key, server.transport]);

  const run = async (action: () => Promise<unknown> | unknown, done?: string): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage(outcomeMessage(await action(), done));
    } catch (error) {
      // A failure that is not a refusal is still a failure, and it is said: a vault that cannot
      // take a token back leaves a sealed token behind, and a rejection that vanishes would
      // leave the person with a card that says "Removed." and a token nobody can name.
      setMessage({ text: t`The action did not finish: ${{ reason: error instanceof Error ? error.message : String(error) }}`, tone: 'error' });
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <li className="mcp-server" data-server={server.name} data-state={health.state} data-reason={health.state === 'failed' ? health.reason : undefined} aria-busy={health.state === 'connecting'}>
      <header className="mcp-server-head">
        <div>
          <h4 className="mcp-server-name">{server.name}</h4>
          <p className="mcp-server-url">
            <code>{server.transport === 'http' ? server.url : [server.command, ...(server.args ?? [])].join(' ')}</code>
          </p>
        </div>
        <span className={`mcp-state is-${health.state}`} data-testid="mcp-state">
          <span className="mcp-dot" aria-hidden="true" />
          {stateLabel(health.state)}
        </span>
      </header>
      {server.transport === 'stdio' ? (
        <p className="mcp-detail" data-testid="mcp-local-process" role="status">
          {local?.state === 'running'
            ? (local.pid === undefined ? t`Local process, running.` : t`Local process, running (PID ${{ pid: local.pid }}).`)
            : local?.state === 'failed'
              ? t`Local process failed: ${{ detail: local.detail ?? 'the program exited' }}`
              : t`Local process, not running.`}
        </p>
      ) : null}
      {health.state === 'failed' ? (
        <FormMessage message={{ text: view.detail, tone: 'error' }} />
      ) : (
        <p className="mcp-detail" role="status" data-testid="mcp-detail">{view.detail}</p>
      )}
      {view.failureDetail === undefined ? null : (
        <details className="field-note">
          <summary><Trans>Server details</Trans></summary>
          <p className="mcp-description">{view.failureDetail}</p>
        </details>
      )}
      {server.transport === 'http' ? <AuthLine mcp={mcp} server={server} /> : null}

      <div className="mcp-actions">
        {CONNECTABLE.has(health.state) ? (
          <>
            <button type="button" className="button is-primary" disabled={busy || !server.enabled} onClick={() => void run(() => mcp.connect(server.key), 'Connected.')}>
              <Trans>Connect</Trans>
            </button>
            <p className="field-note mcp-connect-note"><Trans>Connecting contacts this address. Its tools stay confirm-only until you review them.</Trans></p>
          </>
        ) : (
          <button type="button" className="button" disabled={busy || !server.enabled} onClick={() => void run(() => mcp.refresh(server.key), 'Checked.')}>
            <Trans>Check again</Trans>
          </button>
        )}
        <button
          type="button"
          className="button is-quiet"
          disabled={busy}
          onClick={() => void run(() => client.updateServer(server.key, { enabled: !server.enabled }))}
        >
          {server.enabled ? t`Disable` : t`Enable`}
        </button>
        <button
          type="button"
          className="button is-quiet"
          disabled={busy}
          onClick={() => void run(() => client.disconnect(server.key), 'Disconnected.')}
        >
          <Trans>Disconnect</Trans>
        </button>
        <button type="button" className="button is-quiet" disabled={busy} onClick={() => void run(() => mcp.removeServer(server.key), 'Removed.')}>
          <Trans>Remove</Trans>
        </button>
      </div>

      <label className="mcp-trust">
        <input
          type="checkbox"
          aria-label={accessibleText(t`Trusted for reads: ${{ name: isolate(server.name) }}`)}
          checked={trustTarget ?? server.trustReads}
          disabled={!view.trustAvailable || busy}
          onChange={(event) => {
            const checked = event.target.checked;
            setTrustTarget(checked);
            void run(() => client.setTrustReads(server.key, checked)).finally(() => setTrustTarget(null));
          }}
        />
        <span>
          {view.trustAvailable
            ? t`Trusted for reads. Lets read-only tools run without asking, and only tools the server marks read-only.`
            : t`Trusted for reads. Lets read-only tools run without asking, and only tools the server marks read-only. Review the tool list first; the switch opens after the review.`}
        </span>
      </label>

      {view.review ? <ReviewPanel mcp={mcp} server={server} review={view.review} onChanged={onChanged} /> : null}

      <ToolRows mcp={mcp} server={server} onChanged={onChanged} />
      <CatalogRows
        status={client.catalogStatus(server.key)}
        prompts={client.listPrompts(server.key)}
        resources={client.listResources(server.key)}
        showLists={view.review === undefined}
      />

      {health.state === 'failed' ? null : <FormMessage message={message} />}
    </li>
  );
}
