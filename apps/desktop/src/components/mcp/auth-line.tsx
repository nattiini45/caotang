/**
 * A server card's sign-in line (server-card.tsx): none needed, or whether the bearer token is in this browser's vault and the
 * form that saves it. The token form saves on Enter with the composing-Enter guard (ui-modules §2.5).
 */
/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useReducer, useState, type FormEvent, type ReactNode } from 'react';
import type { McpServerConfig } from '@caotang/mcp-client';

import type { McpApp } from '../../app/mcp.js';
import { useComposingEnter } from '../shared.js';
import { FormMessage } from './form-message.js';

/** The auth line of a card: none needed, or whether the token is in this browser's vault. */
export function AuthLine({ mcp, server }: { mcp: McpApp; server: McpServerConfig }): ReactNode {
  useLingui();
  const [present, setPresent] = useState<boolean | null>(null);
  const [token, setToken] = useState('');
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  const [, refresh] = useReducer((count: number) => count + 1, 0);
  // The token form saves on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from saving it.
  const ime = useComposingEnter();
  useEffect(() => {
    let alive = true;
    void mcp.tokenPresent(server.key).then((value) => {
      if (alive) setPresent(value);
    });
    return () => {
      alive = false;
    };
  }, [mcp, server.key, server.auth]);

  if (server.auth.kind === 'none') {
    return <p className="mcp-auth"><Trans>Sign-in: none needed.</Trans></p>;
  }
  return (
    <div className="mcp-auth">
      <p>
        <Trans>Sign-in: bearer token.</Trans> <span data-testid="mcp-token-status">{present === null ? t`checking…` : present ? t`Token entered in this browser.` : t`Token missing. Enter it again.`}</span>
      </p>
      <form
        className="mcp-token"
        onKeyDown={ime.noteKey}
        onSubmit={(event: FormEvent<HTMLFormElement>) => {
          event.preventDefault();
          if (ime.takesSubmit()) return;
          void mcp.setToken(server.key, token).then((outcome) => {
            if (outcome.ok) {
              setToken('');
              setPresent(true);
              setMessage({ text: t`Token saved. Check the connection again to confirm it.`, tone: 'info' });
            } else {
              setMessage({ text: outcome.message, tone: 'error' });
            }
            refresh();
          }).catch((error: unknown) => setMessage({ text: error instanceof Error ? error.message : String(error), tone: 'error' }));
        }}
      >
        <label>
          <span>{t`Bearer token for ${{ name: isolate(server.name) }}`}</span>
          <input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
        </label>
        <button type="submit" className="button">
          <Trans>Save token</Trans>
        </button>
      </form>
      <FormMessage message={message} />
    </div>
  );
}
