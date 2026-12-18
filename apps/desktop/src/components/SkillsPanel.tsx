/**
 * The Skills panel — a project's reusable writing instructions for the agent ([extensibility.md §10](../../../../docs/architecture/extensibility.md)).
 *
 * It opens from the toolbar. A skill is a folder of instructions in the project; the agent is told of one only after the writer has read
 * all of it and approved it, and a skill whose files change is read and approved again. The panel lists the skills with where each stands,
 * writes and imports them, turns them on and off, and shows the review: every file as plain text, with whatever cannot be seen made visible.
 *
 * This file is the composition: the dialog shell and which view it shows. The views live beside it — the list in
 * skills/skill-list.tsx, the review in skills/review.tsx, the editor in skills/editor.tsx and the new-skill form in
 * skills/new-skill.tsx. The model is app/skills-model.ts and the import helpers are app/skills-import.ts.
 *
 * It speaks of "skills", "instructions", "approve" and "on/off". What the folder is called on disk and how the approval is kept are in
 * the docs, not here.
 */

import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useRef, useState, type ReactNode } from 'react';

import type { ProjectSession } from '../app/session.js';
import { Modal, useModalDialog } from './modal.js';
import { closeDialog, useDialogRequest } from './dialog-requests.js';
import { useSession } from './shared.js';
import { Editor } from './skills/editor.js';
import { NewSkill } from './skills/new-skill.js';
import { Review } from './skills/review.js';
import { SkillList, type View } from './skills/skill-list.js';
import './skills-dialog.css';

/* lingui-set comment="Skills. Interpolated values: name is the skill's own folder name; reason is a failure message; counts are numbers." */

/** The panel, rendered only while its request is open. It is a modal, so it is mounted on open and dropped on close. */
export function SkillsPanel({ session }: { session: ProjectSession }): ReactNode {
  const request = useDialogRequest();
  if (request === null || request.kind !== 'skills') return null;
  return <SkillsDialog session={session} />;
}

function SkillsDialog({ session }: { session: ProjectSession }): ReactNode {
  useLingui();
  useSession(session);
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<View>({ kind: 'list' });

  useModalDialog(dialog);

  const close = (): void => {
    closeDialog();
  };

  return (
    <Modal
      ref={dialog}
      className="project-dialog skills-dialog"
      aria-labelledby="skills-dialog-title"
      onCancel={(event) => {
        // Escape goes back one step: from a skill's review or editor to the list, and from the list out of the panel.
        event.preventDefault();
        if (view.kind === 'list') close();
        else setView({ kind: 'list' });
      }}
    >
      <div className="project-dialog-body">
        <h2 id="skills-dialog-title"><Trans>Skills</Trans></h2>
        {view.kind === 'list' ? <SkillList session={session} onView={setView} onDone={close} /> : null}
        {view.kind === 'review' ? <Review session={session} name={view.name} onBack={() => setView({ kind: 'list' })} /> : null}
        {view.kind === 'edit' ? <Editor session={session} name={view.name} onBack={() => setView({ kind: 'list' })} /> : null}
        {view.kind === 'new' ? <NewSkill session={session} onBack={() => setView({ kind: 'list' })} onCreated={(name) => setView({ kind: 'edit', name })} /> : null}
      </div>
    </Modal>
  );
}
