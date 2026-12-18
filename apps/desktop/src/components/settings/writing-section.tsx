/**
 * Owns the Settings Writing section: the form for the daily word target, the autosave debounce,
 * the focus-mode rails choice and the agent-edit mode, validated where typed and saved through
 * the settings service on Enter. Settings.tsx renders it for its section.
 */
/* lingui-set comment="Interpolated values: DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, DEMO_PROFILE_NAME, checkpointCap, checkpointDays, completion, entryCount, error, field, keptCount, keptDocuments, max, min, model, note, number, problem, product, profile, prompt, provider, requestsTotal, role, size" */

import { useState, type FormEvent, type ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';

import { DEBOUNCE_MAX_MS, DEBOUNCE_MIN_MS, TARGET_MAX_WORDS, type AgentEditMode } from '../../app/settings.js';
import type { AppServices } from '../../app/services.js';
import { formatCount, useComposingEnter } from '../shared.js';
import { FormMessage } from './form-message.js';

export function WritingSection({ services }: { services: AppServices }): ReactNode {
  const current = services.settings.current();
  const [target, setTarget] = useState(String(current.session.dailyTargetWords ?? 0));
  const [debounce, setDebounce] = useState(String(current.editor.autosaveDebounceMs));
  const [hideRails, setHideRails] = useState(current.editor.focusModeHideRails);
  const [agentEditMode, setAgentEditMode] = useState<AgentEditMode>(current.editor.agentEditMode);
  const [message, setMessage] = useState<string | null>(null);
  // The writing settings save on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from saving them.
  const ime = useComposingEnter();

  const save = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (ime.takesSubmit()) return;
    const words = Number(target);
    const ms = Number(debounce);
    if (!Number.isFinite(words) || words < 0 || words > TARGET_MAX_WORDS || !Number.isInteger(words)) {
      setMessage(t`The daily target is a whole number of words from 0 to ${{ max: formatCount(TARGET_MAX_WORDS) }}; 0 means no target.`);
      return;
    }
    if (!Number.isFinite(ms) || ms < DEBOUNCE_MIN_MS || ms > DEBOUNCE_MAX_MS || !Number.isInteger(ms)) {
      setMessage(t`The save delay is a whole number of milliseconds from ${{ min: DEBOUNCE_MIN_MS }} to ${{ max: DEBOUNCE_MAX_MS }}.`);
      return;
    }
    void services.settings.update({ session: { dailyTargetWords: words }, editor: { autosaveDebounceMs: ms, focusModeHideRails: hideRails, agentEditMode } }).then((error) => {
      setMessage(error ?? t`Saved. The save delay applies to the projects you open from now on, and the agent-edit choice to the next document you open.`);
    });
  };

  return (
    <section className="settings-section" aria-labelledby="settings-writing">
      <h3 id="settings-writing">
        <Trans>Writing</Trans>
      </h3>
      <form className="settings-form" noValidate onKeyDown={ime.noteKey} onSubmit={save}>
        <label>
          <span>
            <Trans>Daily target, in words (0 for none)</Trans>
          </span>
          <input type="number" min={0} max={TARGET_MAX_WORDS} step={1} value={target} onChange={(event) => setTarget(event.target.value)} />
        </label>
        <label>
          <span>
            <Trans>
              Save after typing stops, in milliseconds ({DEBOUNCE_MIN_MS}–{DEBOUNCE_MAX_MS})
            </Trans>
          </span>
          <input
            type="number"
            min={DEBOUNCE_MIN_MS}
            max={DEBOUNCE_MAX_MS}
            step={1}
            value={debounce}
            onChange={(event) => setDebounce(event.target.value)}
          />
        </label>
        <label className="settings-check">
          <input type="checkbox" checked={hideRails} onChange={(event) => setHideRails(event.target.checked)} />
          <span>
            <Trans>In focus mode, hide the binder and the inspector</Trans>
          </span>
        </label>
        <label>
          <span><Trans>When you apply an agent edit</Trans></span>
          <select
            value={agentEditMode}
            aria-describedby="agent-edit-help"
            onChange={(event) => setAgentEditMode(event.target.value === 'suggestions' ? 'suggestions' : 'ghost')}
          >
            <option value="ghost"><Trans>Replace the text</Trans></option>
            <option value="suggestions"><Trans>Mark the changes for review</Trans></option>
          </select>
        </label>
        <p className="muted" id="agent-edit-help">
          <Trans>Marking keeps the agent’s new text in the scene and underlines or strikes only the words that changed, so you can keep or put back
          each change. The agent’s text is already saved when the marks appear, so other tools and git see the accepted version, and rejecting
          a change is what edits the file. It covers prose scenes only, not Ink or Fountain. Closing the tab with changes still marked keeps
          the agent’s text. A new agent edit accepts any earlier marks first. The choice applies the next time you open a document.</Trans>
        </p>
        <button type="submit" className="button is-primary">
          <Trans>Save writing settings</Trans>
        </button>
      </form>
      <FormMessage message={message === null ? null : { text: message, tone: 'info' }} />
    </section>
  );
}
