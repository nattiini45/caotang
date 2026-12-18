/**
 * Settings › MCP & tools (extensibility §8, ui-modules §5.2): the master switch, the server cards, the review of each server's
 * tool list, the per-tool rows, the trust toggle, the add form, and the JSON import and export of the server list.
 *
 * The rules this section keeps are the client's, and it shows them as they are: a server is connected only by a click,
 * a tool list that changed waits for a review, a description is shown in full, and a trust grant is offered only after a
 * review. The section holds no state of its own beyond what the form is typing; everything it shows is read from the
 * client after each action.
 *
 * This file is the composition: the master switch, the server list (`mcp/server-card.tsx`), the add form
 * (`mcp/add-server-form.tsx`) and the JSON import and export (`mcp/import-export.tsx`). The parts read the client through
 * the `mcp` app and call `onChanged` so the whole section re-reads it after every action.
 */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useReducer, useState, type ReactNode } from 'react';

import type { McpApp } from '../app/mcp.js';
import { nativeFolderId } from '../app/native-folders.js';
import { projectServerAvailable } from '../app/native-mcp.js';
import type { ProjectSession } from '../app/session.js';
import { ProjectServerSection } from './ProjectServer.js';
import { AddServerForm } from './mcp/add-server-form.js';
import { FormMessage } from './mcp/form-message.js';
import { ImportExport } from './mcp/import-export.js';
import { ServerCard } from './mcp/server-card.js';
import './mcp.css';


/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
export function McpSection({ mcp, session }: { mcp: McpApp; session: ProjectSession | null }): ReactNode {
  useLingui();
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  const client = mcp.client;
  const [message, setMessage] = useState<{ text: string; tone: 'error' } | null>(null);
  const [masterTarget, setMasterTarget] = useState<boolean | null>(null);
  useEffect(() => {
    const stopHealth = client.onHealthChange(() => refresh());
    const stopTools = client.onToolListChanged(() => refresh());
    return () => {
      stopHealth();
      stopTools();
    };
  }, [client]);

  const settings = client.settings();
  const servers = settings.servers;

  return (
    <section className="settings-section mcp-section" aria-labelledby="settings-mcp">
      <h3 id="settings-mcp"><Trans>MCP &amp; tools</Trans></h3>
      <p className="settings-note">
        <Trans>External tool servers are connected by you, one at a time. Caotang does not reach a server until you connect it, and every
        call an agent makes to a server asks you first.</Trans>
      </p>

      {/* The server this app runs over the open folder: only the desktop app has one, so the browser build renders nothing here. */}
      {projectServerAvailable() ? (
        <ProjectServerSection folderId={nativeFolderId(session?.folderBaseline()?.folder ?? null)} />
      ) : null}

      <div className="mcp-master">
        <label className="mcp-switch">
          <input
            type="checkbox"
            role="switch"
            aria-checked={masterTarget ?? settings.enabled}
            checked={masterTarget ?? settings.enabled}
            data-testid="mcp-master"
            disabled={masterTarget !== null}
            onChange={(event) => {
              setMasterTarget(event.target.checked);
              setMessage(null);
              void client.setMasterEnabled(event.target.checked)
                .catch((error: unknown) => setMessage({ text: error instanceof Error ? error.message : String(error), tone: 'error' }))
                .finally(() => { setMasterTarget(null); refresh(); });
            }}
          />
          <span><Trans>Use external tool servers</Trans></span>
        </label>
        <p className="field-note">
          {settings.enabled
            ? t`On. The servers below may be connected. Their tools are searchable only once their tool list has been reviewed.`
            : t`Off. No server is contacted, and no external tool is offered to the agent.`}
        </p>
      </div>
      <FormMessage message={message} />

      <ol className="mcp-servers" aria-label={t`MCP servers`}>
        {servers.length === 0 ? <li className="field-note"><Trans>No servers yet. Add one below, or import a list.</Trans></li> : null}
        {servers.map((server) => (
          <ServerCard key={server.key} mcp={mcp} server={server} onChanged={refresh} />
        ))}
      </ol>

      {/* In Modern the add form waits behind a disclosure while the switch is off (#362), so a section that contacts nothing does not
          lead with a full form; it is still there to fill in ahead of switching on, and switching on opens the same disclosure (the
          form stays mounted, so what was typed stays). Classic keeps the form open. */}
      {document.documentElement.dataset['shell'] === 'modern' ? (
        <details className={settings.enabled ? 'mcp-add-off is-on' : 'mcp-add-off'} open={settings.enabled || undefined}>
          <summary>
            <Trans>Add a server</Trans>
          </summary>
          <AddServerForm mcp={mcp} onAdded={refresh} />
        </details>
      ) : (
        <AddServerForm mcp={mcp} onAdded={refresh} />
      )}
      <ImportExport mcp={mcp} onChanged={refresh} />
    </section>
  );
}
