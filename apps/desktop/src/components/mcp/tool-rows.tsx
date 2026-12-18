/**
 * A server's tool table (server-card.tsx): one row per external tool with its risk badge, pin state and the per-tool enable
 * switch. Each switch reports its outcome on the row and asks the card to re-read the client.
 */
/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
import { accessibleText } from '../../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';
import { riskBadge, type ExternalToolDescriptor, type McpServerConfig } from '@caotang/mcp-client';

import type { McpApp } from '../../app/mcp.js';
import { toolStatusLabel } from '../../app/mcp-model.js';
import { FormMessage } from './form-message.js';

export function ToolRows({ mcp, server, onChanged }: { mcp: McpApp; server: McpServerConfig; onChanged: () => void }): ReactNode {
  useLingui();
  const tools = mcp.client.listTools(server.key);
  if (tools.length === 0) return null;
  return (
    <table className="mcp-tools" aria-label={accessibleText(t`Tools of ${{ name: isolate(server.name) }}`)}>
      <thead>
        <tr>
          <th scope="col"><Trans>Tool</Trans></th>
          <th scope="col"><Trans>Risk</Trans></th>
          <th scope="col"><Trans>Pin</Trans></th>
          <th scope="col"><Trans>On</Trans></th>
        </tr>
      </thead>
      <tbody>
        {tools.map((tool) => (
          <ToolRow key={tool.qualifiedName} mcp={mcp} server={server} tool={tool} onChanged={onChanged} />
        ))}
      </tbody>
    </table>
  );
}

function ToolRow({
  mcp,
  server,
  tool,
  onChanged,
}: {
  mcp: McpApp;
  server: McpServerConfig;
  tool: ExternalToolDescriptor;
  onChanged: () => void;
}): ReactNode {
  useLingui();
  const [message, setMessage] = useState<{ text: string; tone: 'error' } | null>(null);
  const [target, setTarget] = useState<boolean | null>(null);
  return (
    <tr data-tool={tool.toolName}>
      <td>
        <code>{tool.toolName}</code>
      </td>
      <td>
        <span className={`risk-badge is-${riskBadge(tool)}`}>{riskBadge(tool) === 'read' ? t`Read` : t`Asks first`}</span>
      </td>
      <td>
        <span className={`mcp-pin is-${tool.pinState}`}>{toolStatusLabel(tool.pinState)}</span>
      </td>
      <td>
        <input
          type="checkbox"
          aria-label={accessibleText(t`Enable ${{ name: isolate(tool.toolName) }}`)}
          checked={target ?? tool.enabled}
          disabled={target !== null}
          onChange={(event) => {
            setTarget(event.target.checked);
            void mcp.client.setToolEnabled(server.key, tool.toolName, event.target.checked).then((outcome) => {
              setMessage(outcome.ok ? null : { text: outcome.error, tone: 'error' });
              setTarget(null);
              onChanged();
            });
          }}
        />
        <FormMessage message={message} />
      </td>
    </tr>
  );
}
