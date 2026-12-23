/**
 * Owns the Home screen's "Projects in this browser" section: the loading and empty states, each
 * project's row with its actions and the inline rename form. Home.tsx holds the list, the rename
 * state and the lifecycle handlers, and passes them plus the `opening` busy predicate in.
 */
/* lingui-set comment="Interpolated values: action, documents, error, file, folder, name, project, title, words" */

import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { Suspense, type ReactNode } from 'react';

import { accessibleText } from '../../i18n/accessible-text.js';
import type { DirectoryHandleLike } from '../../app/fs-access.js';
import type { ProjectSummary } from '../../app/lifecycle.js';
import { EmptyState, documentsLabel, useComposingEnter, wordsLabel } from '../shared.js';
import type { HomeAction } from './action-texts.js';
import { NativeFolderControls } from './native-folder-controls.js';

export interface ProjectListSectionProps {
  readonly projects: readonly ProjectSummary[] | null;
  /** True while something above the list can still grow: the rows are laid out but not shown, so none moves under a press. */
  readonly held: boolean;
  readonly renaming: { readonly id: string; readonly text: string } | null;
  readonly onChangeRenaming: (value: { readonly id: string; readonly text: string } | null) => void;
  readonly blocked: boolean;
  readonly native: boolean;
  readonly folders: ReadonlyMap<string, DirectoryHandleLike>;
  /** True while the given action is running for the given control, so its button shows the opening state. */
  readonly opening: (action: HomeAction, control: string) => boolean;
  readonly onOpen: (projectId: string) => void;
  readonly onReopenFolder: (projectId: string, remembered: DirectoryHandleLike) => void;
  readonly onCopyToFolder: (projectId: string) => void;
  readonly onRename: (projectId: string, title: string) => void;
  readonly onExport: (projectId: string, title: string) => void;
  readonly onAskRemove: (project: ProjectSummary) => void;
}

export function ProjectListSection({ projects, held, renaming, onChangeRenaming, blocked, native, folders, opening, onOpen, onReopenFolder, onCopyToFolder, onRename, onExport, onAskRemove }: ProjectListSectionProps): ReactNode {
  // The rename form submits on Enter (ui-modules §2.5): the mark from the keydown keeps a composing Enter from renaming.
  const renameIme = useComposingEnter();
  return (
    <section className="home-section" aria-labelledby="home-projects">
      <h2 id="home-projects"><Trans>Projects in this browser</Trans></h2>
      {projects === null ? (
        <p className="muted"><Trans>Looking for your projects…</Trans></p>
      ) : projects.length === 0 ? (
        <EmptyState title={t`No projects here yet`}>
          <Trans>Create one above, or bring in a bundle you exported before. Projects stay in this browser until you remove them.</Trans>
        </EmptyState>
      ) : (
        <ul className="project-list" data-held={held || undefined}>
          {projects.map((project) =>
            renaming !== null && renaming.id === project.id ? (
              <li key={project.id} className="project-row is-renaming">
                <form
                  className="project-rename"
                  aria-label={t`New name for ${{ name: accessibleText(project.name) }}`}
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (renameIme.takesSubmit()) return;
                    onRename(project.id, renaming.text);
                  }}
                  onKeyDown={(event) => {
                    renameIme.noteKey(event);
                    if (event.key === 'Escape') onChangeRenaming(null);
                  }}
                >
                  <label>
                    <span><Trans>New name</Trans></span>
                    <input
                      type="text"
                      value={renaming.text}
                      maxLength={200}
                      autoFocus
                      onChange={(event) => onChangeRenaming({ id: project.id, text: event.target.value })}
                    />
                  </label>
                  <div className="project-actions">
                    <button type="submit" className="button is-primary" disabled={blocked || renaming.text.trim() === ''}>
                      <Trans>Save the name</Trans>
                    </button>
                    <button type="button" className="button is-quiet" onClick={() => onChangeRenaming(null)}>
                      <Trans>Cancel</Trans>
                    </button>
                  </div>
                </form>
              </li>
            ) : (
              <li key={project.id} className="project-row">
                <div className="project-meta">
                  <span className="project-name" id={native ? `native-copy-${project.id}` : undefined}>{project.name}</span>
                  <span className="muted">
                    {t`${{ documents: documentsLabel(project.documents) }} · ${{ words: wordsLabel(project.words) }}`}
                  </span>
                </div>
                <div className="project-actions">
                  <button type="button" className={`button is-primary k-tonal${opening('openingProject', project.id) ? ' is-opening' : ''}`} disabled={blocked} aria-busy={opening('openingProject', project.id) || undefined} onClick={() => onOpen(project.id)}>
                    <Trans context="project action">Open</Trans>
                  </button>
                  {folders.get(project.id) !== undefined ? (
                    <button
                      type="button"
                      className={`button k-quiet${opening('openingFolder', project.id) ? ' is-opening' : ''}`}
                      disabled={blocked}
                      aria-busy={opening('openingFolder', project.id) || undefined}
                      aria-label={t`Reopen folder of ${{ name: accessibleText(project.name) }}`}
                      onClick={() => {
                        const remembered = folders.get(project.id);
                        if (remembered !== undefined) onReopenFolder(project.id, remembered);
                      }}
                    >
                      <Trans>Reopen folder</Trans>
                    </button>
                  ) : null}
                  {native ? (
                    <Suspense fallback={null}>
                      <NativeFolderControls kind="copy" disabled={blocked} nameId={`native-copy-${project.id}`} copy={() => onCopyToFolder(project.id)} />
                    </Suspense>
                  ) : null}
                  <button
                    type="button"
                    className="button k-quiet"
                    disabled={blocked}
                    aria-label={t`Rename ${{ name: accessibleText(project.name) }}`}
                    onClick={() => onChangeRenaming({ id: project.id, text: project.name })}
                  >
                    <Trans>Rename</Trans>
                  </button>
                  <button
                    type="button"
                    className="button k-quiet"
                    disabled={blocked}
                    aria-label={t`Export ${{ name: accessibleText(project.name) }} as a bundle`}
                    onClick={() => onExport(project.id, project.name)}
                  >
                    <Trans>Export</Trans>
                  </button>
                  <button
                    type="button"
                    className="button is-quiet is-danger"
                    disabled={blocked}
                    aria-label={t`Remove ${{ name: accessibleText(project.name) }} from this browser`}
                    onClick={() => onAskRemove(project)}
                  >
                    <Trans>Remove</Trans>
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}
