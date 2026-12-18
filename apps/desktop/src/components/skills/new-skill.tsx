/**
 * The new-skill view of the Skills panel (../SkillsPanel.tsx): asks for a folder name, checks it against the skills already in
 * the project, and writes the starter instructions file through the project session before opening the editor on it.
 */
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import { SKILL_FILE } from '@caotang/skills';

import { isImeEnter } from '../../app/keymap.js';
import { nameProblem, skillTemplate } from '../../app/skills-model.js';
import type { ProjectSession } from '../../app/session.js';
import { explain } from '../actions.js';
import { useReport } from '../shared.js';

/* lingui-set comment="Skills. Interpolated values: name is the skill's own folder name; reason is a failure message; counts are numbers." */

export function NewSkill({ session, onBack, onCreated }: { session: ProjectSession; onBack: () => void; onCreated: (name: string) => void }): ReactNode {
  useLingui();
  const report = useReport();
  const [name, setName] = useState('');
  const taken = session.skills().rows.map((row) => row.name);
  const problem = nameProblem(name.trim(), [...taken, ...session.skills().problems.map((p) => p.folder)]);

  const create = (): void => {
    const trimmed = name.trim();
    if (problem !== undefined) return;
    const result = session.writeSkillFile(trimmed, SKILL_FILE, skillTemplate(trimmed));
    if (!result.ok) {
      report({ text: explain(result.error), tone: 'error' });
      return;
    }
    onCreated(trimmed);
  };

  return (
    <>
      <h3 className="skills-heading"><Trans>New skill</Trans></h3>
      <label className="project-dialog-field">
        <span className="field-label"><Trans>Name</Trans></span>
        <input
          type="text"
          value={name}
          maxLength={64}
          autoFocus
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isImeEnter(event)) create();
          }}
        />
        <span className="project-dialog-help"><Trans>Lower-case letters, digits and hyphens, such as close-third-person.</Trans></span>
      </label>
      {name.trim() !== '' && problem !== undefined ? (
        <p className="project-dialog-error" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="confirm-actions">
        <button type="button" className="button is-quiet" onClick={onBack}>
          <Trans>Cancel</Trans>
        </button>
        <button type="button" className="button is-primary" disabled={problem !== undefined} onClick={create}>
          <Trans>Create</Trans>
        </button>
      </div>
    </>
  );
}
