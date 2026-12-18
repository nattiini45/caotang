/**
 * The skills list view of the Skills panel (../SkillsPanel.tsx): the skills in the project with where each stands, the
 * new/import buttons, the approve, edit, turn on/off and delete actions, and the folders that cannot be used. Every change
 * goes through the project session and its outcome is reported through the shared report.
 */
import { isolate } from '@caotang/i18n';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useRef, useState, type ReactNode } from 'react';

import { importPicked, nameFromFile, pickedFromZip, type PickedFile } from '../../app/skills-import.js';
import { reviewLine, scriptsNotice, type SkillRow } from '../../app/skills-model.js';
import type { ProjectSession } from '../../app/session.js';
import { explain } from '../actions.js';
import { useReport } from '../shared.js';

/* lingui-set comment="Skills. Interpolated values: name is the skill's own folder name; reason is a failure message; counts are numbers." */

/** The view the panel is showing: the list, one skill's review, one skill's editor, or a new skill. */
export type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'review'; readonly name: string }
  | { readonly kind: 'edit'; readonly name: string }
  | { readonly kind: 'new' };

function waitingText(waiting: number): string {
  return plural(waiting, { one: '# skill is waiting for you to read and approve it.', other: '# skills are waiting for you to read and approve them.' });
}

export function SkillList({ session, onView, onDone }: { session: ProjectSession; onView: (view: View) => void; onDone: () => void }): ReactNode {
  useLingui();
  const report = useReport();
  const folder = useRef<HTMLInputElement>(null);
  const zip = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const view = session.skills();

  const say = (text: string, tone: 'info' | 'error'): void => report({ text, tone });

  const importFiles = async (picked: readonly PickedFile[], fallback: string): Promise<void> => {
    setBusy(true);
    try {
      const outcome = await importPicked(session, picked, fallback);
      say(outcome.text, outcome.tone);
    } catch (error) {
      say(t`The skill could not be read: ${{ reason: error instanceof Error ? error.message : String(error) }}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const onFolder = (files: FileList | null): void => {
    if (files === null || files.length === 0) return;
    const picked: PickedFile[] = [...files].map((file) => ({
      path: file.webkitRelativePath === '' ? file.name : file.webkitRelativePath,
      size: file.size,
      read: async () => new Uint8Array(await file.arrayBuffer()),
    }));
    void importFiles(picked, 'imported-skill');
  };

  const onZip = async (file: File | undefined): Promise<void> => {
    if (file === undefined) return;
    setBusy(true);
    try {
      const unpacked = await pickedFromZip(new Uint8Array(await file.arrayBuffer()));
      if ('problem' in unpacked) {
        say(unpacked.problem, 'error');
        return;
      }
      const outcome = await importPicked(session, unpacked.files, nameFromFile(file.name) || 'imported-skill');
      say(outcome.text, outcome.tone);
    } catch (error) {
      say(t`The skill could not be read: ${{ reason: error instanceof Error ? error.message : String(error) }}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggle = (row: SkillRow): void => {
    const result = session.setSkillEnabled(row.name, !row.enabled);
    if (!result.ok) say(explain(result.error), 'error');
  };

  const remove = (row: SkillRow): void => {
    const result = session.deleteSkill(row.name);
    if (!result.ok) say(explain(result.error), 'error');
    else say(t`Deleted the skill “${{ name: isolate(row.name) }}”. Undo brings it back.`, 'info');
  };

  return (
    <>
      <p className="skills-subtitle"><Trans>Reusable writing instructions for the agent</Trans></p>
      <p className="project-dialog-help">
        <Trans>A skill is a folder of instructions kept in your project. The agent can use a skill only after you have read all of it and approved it,
        and a skill you or another program changes has to be approved again.</Trans>
      </p>

      <div className="project-dialog-row">
        <button type="button" className="button" disabled={busy} onClick={() => onView({ kind: 'new' })}>
          <Trans>New skill…</Trans>
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => folder.current?.click()}>
          <Trans>Import a folder…</Trans>
        </button>
        <button type="button" className="button" disabled={busy} onClick={() => zip.current?.click()}>
          <Trans>Import a zip…</Trans>
        </button>
      </div>
      <input
        ref={folder}
        type="file"
        multiple
        hidden
        aria-label={t`Skill folder`}
        // A folder is picked whole; the browser lists its files with their paths (webkitRelativePath).
        {...{ webkitdirectory: '' }}
        onChange={(event) => {
          onFolder(event.target.files);
          event.target.value = '';
        }}
      />
      <input
        ref={zip}
        type="file"
        accept=".zip,application/zip"
        hidden
        aria-label={t`Skill zip`}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          void onZip(file);
        }}
      />

      {view.rows.length === 0 && view.problems.length === 0 ? <p className="skills-empty"><Trans>This project has no skills yet.</Trans></p> : null}
      {view.waiting > 0 ? (
        <p className="skills-waiting" role="status">
          {waitingText(view.waiting)}
        </p>
      ) : null}

      <ul className="skills-list" aria-label={t`Skills`}>
        {view.rows.map((row) => (
          <li key={row.name} className="skills-row" data-skill={row.name} data-review={row.review}>
            <div className="skills-row-head">
              <strong className="skills-name">{row.name}</strong>
              {!row.enabled ? <span className="chip"><Trans>Off</Trans></span> : null}
              {row.hasScripts ? <span className="chip" title={scriptsNotice()}><Trans>Includes scripts</Trans></span> : null}
              {row.writerOnly ? <span className="chip"><Trans>Only you use it</Trans></span> : null}
            </div>
            <p className="skills-description">{row.description}</p>
            <p className={`skills-review${row.review === 'reviewed' ? '' : ' is-open'}`}>{reviewLine(row)}</p>
            <div className="project-dialog-row">
              <button type="button" className={`button${row.review === 'reviewed' ? '' : ' is-primary'}`} onClick={() => onView({ kind: 'review', name: row.name })}>
                {row.review === 'reviewed' ? t`Read again` : t`Read and approve…`}
                <span className="visually-hidden"> {row.name}</span>
              </button>
              <button type="button" className="button" onClick={() => onView({ kind: 'edit', name: row.name })}>
                <Trans>Edit</Trans><span className="visually-hidden"> {row.name}</span>
              </button>
              <button type="button" className="button" onClick={() => toggle(row)}>
                {row.enabled ? t`Turn off` : t`Turn on`}
                <span className="visually-hidden"> {row.name}</span>
              </button>
              <button type="button" className="button is-quiet is-danger" onClick={() => remove(row)}>
                <Trans>Delete</Trans><span className="visually-hidden"> {row.name}</span>
              </button>
            </div>
          </li>
        ))}
      </ul>

      {view.problems.length > 0 ? (
        <section aria-label={t`Skills that cannot be used`}>
          <h3 className="skills-heading"><Trans>Skills that cannot be used</Trans></h3>
          <ul className="skills-problems">
            {view.problems.map((problem) => (
              <li key={`${problem.folder}:${problem.text}`}>{problem.text}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="confirm-actions">
        <button type="button" className="button is-primary" onClick={onDone}>
          <Trans>Done</Trans>
        </button>
      </div>
    </>
  );
}
