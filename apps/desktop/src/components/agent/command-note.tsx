/**
 * What the last slash command said: help, a missing or ambiguous argument, the context, or why a
 * line was kept. It is the panel's, not a turn's. Mounted by `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import { useState, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { ContextOverrides, ContextRef } from '@caotang/harness';
import type { CommandNote } from '../../app/slash-model.js';
import { RequestContext } from '../RequestContext.js';

/** The panel's note of what a slash command answered, with its argument form or prompt preview. */
export function CommandNoteView({ note, onDismiss, onRun, onConfirmPrompt, contextOverrides, onContextChoice }: {
  note: CommandNote;
  onDismiss: () => void;
  onRun: (line: string, values?: Readonly<Record<string, string>>, promptSelection?: string) => void;
  onConfirmPrompt: () => void;
  contextOverrides: ContextOverrides;
  onContextChoice: (ref: ContextRef, choice: 'remove' | 'exclude') => void;
}): ReactNode {
  return (
    <section className={`agent-command-note is-${note.kind}`} role="status" aria-label={t`Command result`} data-testid="agent-command-note">
      <p className="agent-command-title">{note.title}</p>
      {note.requestContext === undefined ? null : <RequestContext request={note.requestContext} running={note.contextRunning === true} pinned={note.contextRunning ? undefined : contextOverrides.include}
        onExclude={note.contextRunning ? undefined : (ref) => onContextChoice(ref, 'exclude')} onRestore={note.contextRunning ? undefined : (ref) => onContextChoice(ref, 'remove')} />}
      {note.argument === undefined ? null : <CommandArgument key={`${note.argument.promptSelection ?? ''}:${note.argument.line}:${note.argument.name}`} argument={note.argument} onRun={onRun} />}
      {note.prompt === undefined ? null : <>
        <p><Trans>Read the messages in full before sending them. Nothing has been sent.</Trans></p>
        <pre className="mcp-prompt-preview" data-testid="mcp-prompt-preview">{note.prompt.text}</pre>
        <button type="button" className="button is-primary" onClick={onConfirmPrompt}><Trans>Send these messages</Trans></button>
      </>}
      {note.requestContext !== undefined ? <p>{note.contextRunning ? t`This is the active turn’s request. No additional request was sent.` : t`No request was sent to work this out.`}</p> : note.lines.length === 0 ? null : (
        <ul>
          {note.lines.map((line, index) => (
            <li key={`${index}:${line}`}>{line}</li>
          ))}
        </ul>
      )}
      <button type="button" className="button is-quiet" onClick={onDismiss}>
        <Trans>Dismiss</Trans>
      </button>
    </section>
  );
}

function CommandArgument({ argument, onRun }: { readonly argument: NonNullable<CommandNote['argument']>; readonly onRun: (line: string, values?: Readonly<Record<string, string>>, promptSelection?: string) => void }): ReactNode {
  const [value, setValue] = useState('');
  return <form className="settings-form" onSubmit={(event) => {
    event.preventDefault();
    if (argument.values !== undefined) {
      onRun(argument.line, { ...argument.values, [argument.name]: value }, argument.promptSelection);
      return;
    }
    const word = JSON.stringify(value);
    onRun(`${argument.line} ${/^[1-9]$/u.test(argument.name) ? word : `${argument.name}=${word}`}`);
  }}>
    <label>{t`Argument`}: <bdi>{argument.name}</bdi><input value={value} onChange={(event) => setValue(event.target.value)} required /></label>
    <button type="submit" className="button" disabled={value.trim() === ''}>{t`Run command`}</button>
  </form>;
}
