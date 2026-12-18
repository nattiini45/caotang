/**
 * The add-a-server form (McpSection.tsx): name, address and sign-in, saved with the composing-Enter guard (ui-modules §2.5).
 * A server it adds is not connected yet; the message says so and the section re-reads the list.
 */
/* lingui-set comment="MCP servers. Interpolated values: name and names are text the writer or a server supplied; reason is a failure message; count is a number." */
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type FormEvent, type ReactNode } from 'react';

import type { McpApp } from '../../app/mcp.js';
import { useComposingEnter } from '../shared.js';
import { FormMessage } from './form-message.js';

export function AddServerForm({ mcp, onAdded }: { mcp: McpApp; onAdded: () => void }): ReactNode {
  useLingui();
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [sign, setSign] = useState<'none' | 'bearer'>('none');
  const [token, setToken] = useState('');
  const [message, setMessage] = useState<{ text: string; tone: 'info' | 'error' } | null>(null);
  // The add form saves on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from adding a server.
  const ime = useComposingEnter();

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (ime.takesSubmit()) return;
    void mcp
      .addServer({ name, url, ...(sign === 'bearer' ? { token } : {}) })
      .then((outcome) => {
        if (!outcome.ok) {
          setMessage({ text: outcome.message, tone: 'error' });
          return;
        }
        setMessage({ text: t`Added “${{ name: isolate(outcome.server.name) }}”. It is not connected yet: connect it to review its tools.`, tone: 'info' });
        setName('');
        setUrl('');
        setToken('');
        onAdded();
      }).catch((error: unknown) => setMessage({ text: error instanceof Error ? error.message : String(error), tone: 'error' }));
  };

  return (
    <form className="settings-form mcp-add" aria-label={t`Add a server`} onKeyDown={ime.noteKey} onSubmit={submit} data-testid="mcp-add">
      <h4><Trans>Add a server</Trans></h4>
      <label>
        <span><Trans>Name</Trans></span>
        <input type="text" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label>
        <span><Trans>Server address (https://…, or http://localhost…)</Trans></span>
        <input type="url" value={url} onChange={(event) => setUrl(event.target.value)} />
      </label>
      <label>
        <span><Trans>Sign-in</Trans></span>
        <select value={sign} onChange={(event) => setSign(event.target.value === 'bearer' ? 'bearer' : 'none')}>
          <option value="none"><Trans>None</Trans></option>
          <option value="bearer"><Trans>Bearer token</Trans></option>
        </select>
      </label>
      {sign === 'bearer' ? (
        <label>
          <span><Trans>Bearer token</Trans></span>
          <input type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} />
        </label>
      ) : null}
      <button type="submit" className="button is-primary">
        <Trans>Add server</Trans>
      </button>
      <FormMessage message={message} />
    </form>
  );
}
