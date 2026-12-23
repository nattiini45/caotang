/**
 * The server list as JSON (McpSection.tsx): import a list (each refused entry is named with its reason) and show the list
 * this browser would export. The list never holds a token, a review or a trust grant.
 */
/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import type { McpApp } from '../../app/mcp.js';

export function ImportExport({ mcp, onChanged }: { mcp: McpApp; onChanged: () => void }): ReactNode {
  useLingui();
  const [text, setText] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const [result, setResult] = useState<{ added: readonly string[]; refused: readonly { entry: string; reason: string }[] } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <section className="mcp-io" aria-label={t`Server list as JSON`}>
      <h4><Trans>Server list as JSON</Trans></h4>
      <p className="field-note"><Trans>The list holds names, addresses and enabled tools. It never holds a token, a review or a trust grant.</Trans></p>
      <label className="settings-form">
        <span><Trans>Import a list</Trans></span>
        <textarea rows={4} value={text} onChange={(event) => setText(event.target.value)} aria-label={t`Server list to import`} />
      </label>
      <div className="mcp-actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void mcp.importServers(text, new Date().toISOString()).then((outcome) => {
              setResult(outcome);
              if (outcome.refused.length === 0) setText('');
              onChanged();
            }).finally(() => setBusy(false));
          }}
        >
          <Trans>Import</Trans>
        </button>
        <button type="button" className="button is-quiet" onClick={() => setShown(mcp.exportText())}>
          <Trans>Show the list</Trans>
        </button>
      </div>
      {result !== null ? (
        <div className="mcp-import-result" role="status" data-testid="mcp-import-result">
          <p>{result.added.length === 0 ? t`No server was added.` : t`Added ${{ count: result.added.length }}: ${{ names: isolate(result.added.join(', ')) }}.`}</p>
          {result.refused.length > 0 ? (
            <ul aria-label={t`Refused entries`}>
              {result.refused.map((refusal) => (
                <li key={`${refusal.entry}:${refusal.reason}`}>
                  {refusal.entry}: {refusal.reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {shown !== null ? <textarea className="mcp-export" readOnly rows={8} aria-label={t`Server list`} value={shown} /> : null}
    </section>
  );
}
