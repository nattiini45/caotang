/**
 * The threads part of a scene's declarations (../inspector/scene-meta-section.tsx): the threads a scene sets up and the scene
 * where each is paid off. Adding, editing and removing write ScenePatch thread changes through the section's apply callback.
 */
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { useState, type ReactNode } from 'react';
import { THREAD_ID_LIMIT, THREAD_NOTE_LIMIT, type ScenePatch, type SceneThread } from '@caotang/bus';
import { accessibleText } from '../../i18n/accessible-text.js';
import { UserText } from '../../i18n/UserText.js';

/* lingui-set comment="Names, titles, notes and thread handles are writer content. kind is a stored document or knowledge-relation token; count is the number of mentions." */

export function ThreadsEditor({ threads, documents, apply }: {
  threads: readonly SceneThread[];
  documents: readonly { readonly id: string; readonly title: string }[];
  apply: (patch: ScenePatch) => void;
}): ReactNode {
  useLingui();
  const [editing, setEditing] = useState<string | null>(null);
  const [handle, setHandle] = useState('');
  const [payoff, setPayoff] = useState('');
  const [note, setNote] = useState('');
  const reset = (): void => { setEditing(null); setHandle(''); setPayoff(''); setNote(''); };
  const submit = (): void => {
    const thread: SceneThread = note.trim() === '' ? { id: handle.trim(), payoff } : { id: handle.trim(), payoff, note: note.trim() };
    apply(editing === null ? { threads_add: [thread] } : { threads_remove: [editing], threads_add: [thread] });
    reset();
  };
  const titleOf = (id: string): string => documents.find((doc) => doc.id === id)?.title ?? t`a document that is gone`;
  return (
    <div className="scene-chips scene-threads" data-testid="scene-threads">
      <p className="field-label"><Trans>Threads this scene sets up</Trans></p>
      <ul className="thread-list" aria-label={t`Threads`}>
        {threads.length === 0 ? <li className="field-note"><Trans>None declared.</Trans></li> : null}
        {threads.map((thread) => (
          <li key={thread.id} className="thread-row">
            <span>{thread.note === undefined
              ? <Trans><strong><UserText value={thread.id} /></strong> is paid off in <UserText value={titleOf(thread.payoff)} /></Trans>
              : <Trans><strong><UserText value={thread.id} /></strong> is paid off in <UserText value={titleOf(thread.payoff)} />: <UserText value={thread.note} /></Trans>}</span>
            <button type="button" className="chip-remove" aria-label={accessibleText(t`Edit the thread ${{ name: thread.id }}`)} onClick={() => { setEditing(thread.id); setHandle(thread.id); setPayoff(thread.payoff); setNote(thread.note ?? ''); }}><Trans>Edit</Trans></button>
            <button type="button" className="chip-remove" aria-label={accessibleText(t`Remove the thread ${{ name: thread.id }}`)} onClick={() => apply({ threads_remove: [thread.id] })}>×</button>
          </li>
        ))}
      </ul>
      <label className="scene-field"><span><Trans>Thread name</Trans></span><input type="text" aria-label={t`Thread name`} maxLength={THREAD_ID_LIMIT} value={handle} onChange={(event) => setHandle(event.target.value)} /></label>
      <label className="scene-field">
        <span><Trans>Paid off in</Trans></span>
        <select aria-label={t`Paid off in`} value={payoff} onChange={(event) => setPayoff(event.target.value)}>
          <option value=""><Trans>Choose a scene…</Trans></option>
          {documents.map((doc) => <option key={doc.id} value={doc.id}>{doc.title}</option>)}
        </select>
      </label>
      <label className="scene-field"><span><Trans>What the payoff is for</Trans></span><input type="text" aria-label={t`What the payoff is for`} maxLength={THREAD_NOTE_LIMIT} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <div className="thread-actions">
        <button type="button" disabled={handle.trim() === '' || payoff === ''} onClick={submit}>{editing === null ? t`Add thread` : t`Save thread`}</button>
        {editing === null ? null : <button type="button" onClick={reset}><Trans>Cancel</Trans></button>}
      </div>
    </div>
  );
}
