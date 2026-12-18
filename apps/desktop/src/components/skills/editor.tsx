/**
 * The skill editor view of the Skills panel (../SkillsPanel.tsx): one skill's main instructions file as a textarea, with the
 * draft checked before saving. Saving writes the file through the project session and tells the writer whether the agent has
 * to approve the skill again.
 */
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import { SKILL_FILE } from '@caotang/skills';

import { draftProblem } from '../../app/skills-model.js';
import type { ProjectSession } from '../../app/session.js';
import { explain } from '../actions.js';
import { useReport } from '../shared.js';

/* lingui-set comment="Skills. Interpolated values: name is the skill's own folder name; reason is a failure message; counts are numbers." */

export function Editor({ session, name, onBack }: { session: ProjectSession; name: string; onBack: () => void }): ReactNode {
  useLingui();
  const report = useReport();
  const row = session.skills().rows.find((candidate) => candidate.name === name);
  const files = session.state.skills.get(name);
  const main = files?.find((file) => file.path === SKILL_FILE);
  const original = main === undefined ? '' : new TextDecoder('utf-8').decode(main.bytes);
  const [draft, setDraft] = useState(original);
  const problem = files === undefined ? t`This skill is not in the project any more.` : draftProblem(name, files, draft);

  if (files === undefined) {
    return (
      <>
        <p><Trans>This skill is not in the project any more.</Trans></p>
        <button type="button" className="button" onClick={onBack}>
          <Trans>Back</Trans>
        </button>
      </>
    );
  }

  const save = (): void => {
    if (draft === original) {
      onBack();
      return;
    }
    const result = session.writeSkillFile(name, SKILL_FILE, draft);
    if (!result.ok) {
      report({ text: explain(result.error), tone: 'error' });
      return;
    }
    report({
      text: row?.review === 'reviewed' ? t`Saved “${{ name: isolate(name) }}”. The agent does not see it until you approve it again.` : t`Saved “${{ name: isolate(name) }}”.`,
      tone: 'info',
    });
    onBack();
  };

  return (
    <>
      <h3 className="skills-heading">{t`Instructions of “${{ name: isolate(name) }}”`}</h3>
      <p className="project-dialog-help">
        <Trans>The text between the two lines of dashes at the top gives the skill its name and says when to use it. Everything after it is what the agent reads.
        Saving a change means you approve the skill again before the agent can use it.</Trans>
      </p>
      <label className="project-dialog-field">
        <span className="field-label"><Trans>Instructions</Trans></span>
        <textarea className="skills-editor" value={draft} rows={16} spellCheck={false} onChange={(event) => setDraft(event.target.value)} />
      </label>
      {problem !== undefined ? (
        <p className="project-dialog-error" role="alert">
          {problem}
        </p>
      ) : (
        <p className="project-dialog-help" role="status">
          <Trans>This skill can be used.</Trans>
        </p>
      )}
      <div className="confirm-actions">
        <button type="button" className="button is-quiet" onClick={onBack}>
          <Trans>Cancel</Trans>
        </button>
        <button type="button" className="button is-primary" disabled={problem !== undefined} onClick={save}>
          <Trans>Save</Trans>
        </button>
      </div>
    </>
  );
}
