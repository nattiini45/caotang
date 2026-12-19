/**
 * The skills review view of the Skills panel (../SkillsPanel.tsx): one skill's every file as plain text, with scripts, allowed
 * tools, other files, invisible characters and comments made visible before the writer approves it. Approving goes through the
 * project session and reports the outcome.
 */
import { accessibleText } from '../../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useMemo, type ReactNode } from 'react';

import { allowedToolsNotice, otherFilesNotice, reviewCardOf, scriptsNotice, sizeLabel } from '../../app/skills-model.js';
import type { ProjectSession } from '../../app/session.js';
import { useReport } from '../shared.js';

/* lingui-set comment="Skills. Interpolated values: name is the skill's own folder name; reason is a failure message; counts are numbers." */

function otherFilesText(otherFiles: number): string {
  return plural(otherFiles, { one: '# other file.', other: '# other files.' });
}

function invisibleText(invisible: number): string {
  return plural(invisible, { one: '# character that cannot be seen.', other: '# characters that cannot be seen.' });
}

function commentsText(comments: number): string {
  return plural(comments, { one: '# comment.', other: '# comments.' });
}

export function Review({ session, name, onBack }: { session: ProjectSession; name: string; onBack: () => void }): ReactNode {
  useLingui();
  const report = useReport();
  const row = session.skills().rows.find((candidate) => candidate.name === name);
  const card = useMemo(() => (row === undefined ? undefined : reviewCardOf(row.skill)), [row]);
  if (row === undefined || card === undefined) {
    return (
      <>
        <p><Trans>This skill is not in the project any more.</Trans></p>
        <button type="button" className="button" onClick={onBack}>
          <Trans>Back</Trans>
        </button>
      </>
    );
  }

  const approve = async (): Promise<void> => {
    await session.approveSkill(name);
    report({
      text: row.enabled && !row.writerOnly ? t`Approved “${{ name: isolate(name) }}”. The agent can use it now.` : t`Approved “${{ name: isolate(name) }}”.`,
      tone: 'info',
    });
    onBack();
  };

  return (
    <>
      <h3 className="skills-heading">{t`Read “${{ name: isolate(card.name) }}”`}</h3>
      <p className="project-dialog-help">
        <Trans>This is everything in the skill, exactly as it is, as plain text. The agent will read the instructions. Read all of it before you approve it.</Trans>
      </p>
      <p className="skills-description">{card.description}</p>

      <div className="skills-notices">
        {card.scripts.length > 0 ? (
          <div role="note" className="skills-notice">
            <strong><Trans>Includes scripts.</Trans></strong> {scriptsNotice()}
            <ul>
              {card.scripts.map((path) => (
                <li key={path}>{path}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {card.allowedTools !== undefined ? (
          <div role="note" className="skills-notice">
            <strong><Trans>Allowed tools:</Trans></strong> {card.allowedTools}. {allowedToolsNotice()}
          </div>
        ) : null}
        {card.otherFiles > 0 ? (
          <div role="note" className="skills-notice">
            <strong>{otherFilesText(card.otherFiles)}</strong> {otherFilesNotice()}
          </div>
        ) : null}
        {card.invisible > 0 ? (
          <div role="note" className="skills-notice is-warning">
            <strong>{invisibleText(card.invisible)}</strong>{' '}
            <Trans>Each is shown below as its code in brackets, like ⟦U+200B⟧.</Trans>
          </div>
        ) : null}
        {card.comments > 0 ? (
          <div role="note" className="skills-notice is-warning">
            <strong>{commentsText(card.comments)}</strong>{' '}
            <Trans>A comment is text that a formatted view would hide. It is shown below as written.</Trans>
          </div>
        ) : null}
      </div>

      {card.files.map((file) => (
        <section key={file.path} className="skills-file" aria-label={accessibleText(file.label)}>
          <h4 className="skills-file-name">
            {file.label} <span className="skills-file-size">{sizeLabel(file.size)}</span>
          </h4>
          {file.text === undefined ? (
            <p className="project-dialog-help"><Trans>This file is not text. It is kept with the skill and is part of what you approve.</Trans></p>
          ) : (
            <pre className="skills-text" tabIndex={0} aria-label={accessibleText(t`Text of ${{ name: isolate(file.label) }}`)}>
              {file.text}
            </pre>
          )}
        </section>
      ))}

      <div className="confirm-actions">
        <button type="button" className="button is-quiet" onClick={onBack}>
          <Trans>Back</Trans>
        </button>
        <button type="button" className="button is-primary" onClick={() => void approve()}>
          <Trans>Approve this skill</Trans>
        </button>
      </div>
    </>
  );
}
