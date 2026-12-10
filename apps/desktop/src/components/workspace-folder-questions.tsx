/**
 * The questions the workspace asks before a delete or a folder save writes over something (project-format §4, ui-modules §5.3): what a
 * delete removes, the save state in the toolbar, and the question a stopped folder save asks, in the words the writer needs to answer it.
 */
/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

import type { ReactNode } from 'react';
import { plural, select, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';

import type { FolderOffer } from '../app/folder-save-model.js';
import type { saveStateWords } from '../app/integrity-model.js';
import type { FolderFileChange, FolderFilePreview } from '../app/lifecycle.js';
import type { SaveState } from '../app/session.js';
import { accessibleText } from '../i18n/accessible-text.js';
import { ChoiceDialog, ConfirmDialog } from './shared.js';
import type { FolderSave } from './use-folder-save.js';

/** The marker before each line of a folder diff; any other kind is an elision. */
const DIFF_MARKERS: Partial<Record<string, string>> = { folder: '− ', tab: '+ ', context: '  ' };

/**
 * The folder save's open question, if any: an overwrite question (with "Save as a new folder…" first where a new folder answers it),
 * or the question "Save as a new folder…" asks of a folder that is not empty.
 */
export function FolderSaveQuestions({ folderSave }: { folderSave: FolderSave }): ReactNode {
  const asking = folderSave.state.kind === 'asking' ? folderSave.state.question : null;
  const question = asking?.kind === 'overwrite' ? folderQuestion(asking.offer) : null;
  const notEmptyFolder = asking?.kind === 'not-empty' ? asking.name : null;
  const saveAsNewFolder = (): void => folderSave.pick(true);
  return (
    <>
      <ConfirmDialog
        open={question !== null && !question.newFolder}
        title={question?.title ?? t`Save to the folder?`}
        confirmLabel={question?.confirm ?? t`Save`}
        onCancel={folderSave.cancel}
        onConfirm={folderSave.answer}
      >
        {question !== null && !question.newFolder ? question.body : null}
      </ConfirmDialog>
      {/* The questions that can be answered with a new folder: changed documents, another project, and an earlier save of this one. */}
      <ChoiceDialog
        open={question !== null && question.newFolder}
        title={question?.title ?? t`Save to the folder?`}
        choices={[
          { label: t`Save as a new folder…`, onChoose: saveAsNewFolder },
          { label: question?.confirm ?? t`Save`, onChoose: folderSave.answer, danger: true },
        ]}
        onCancel={folderSave.cancel}
      >
        {question !== null && question.newFolder ? question.body : null}
      </ChoiceDialog>
      <ChoiceDialog
        open={notEmptyFolder !== null}
        title={notEmptyQuestion(notEmptyFolder ?? '').title}
        choices={[{ label: t`Choose another folder…`, onChoose: saveAsNewFolder }]}
        onCancel={folderSave.cancel}
      >
        {notEmptyQuestion(notEmptyFolder ?? '').body}
      </ChoiceDialog>
    </>
  );
}

export function DeleteSummary({ descendants, documents, words }: { descendants: number; documents: number; words: number }): ReactNode {
  if (descendants === 0) {
    return (
      <p>
        {t`This removes the item and its ${plural(words, { one: '# word', other: '# words' })} from the project. You can undo it right after with Ctrl+Z.`}
      </p>
    );
  }
  return (
    <p>
      {documents > 0
        ? t`This removes the item, the ${plural(descendants, { one: '# item', other: '# items' })} inside it, and ${plural(words, { one: '# word', other: '# words' })} across ${plural(documents, { one: '# document', other: '# documents' })}. You can undo it right after with Ctrl+Z.`
        : t`This removes the item, the ${plural(descendants, { one: '# item', other: '# items' })} inside it. You can undo it right after with Ctrl+Z.`}
    </p>
  );
}

/**
 * The save state in the toolbar. A failure says what is safe right now and the one thing to do about it (ui-modules §5.3, rule 4):
 * the words are in this tab and are written again on the next change, and a backup is the copy that does not depend on the browser.
 */
export function SaveIndicator({ state, words, onExport }: { state: SaveState; words: ReturnType<typeof saveStateWords>; onExport: () => void }): ReactNode {
  return (
    <span className={`save-state is-${state}`} role="status" data-testid="save-state" data-state={state}>
      {words.text}
      {words.offersBackup ? (
        <>
          {' '}
          <button type="button" className="button is-quiet" onClick={onExport}>
            <Trans>Export a backup</Trans>
          </button>
        </>
      ) : null}
    </span>
  );
}

/** The changed files, one line each, for a question that names them. Nothing renders for a save with none. */
function changedFilesList(files: readonly FolderFileChange[], previews: readonly FolderFilePreview[], omittedPreviews: number): ReactNode {
  if (files.length === 0) return null;
  const MAX_VISIBLE_FOLDER_FILE_LABELS = 12;
  const hiddenLabels = files.length - MAX_VISIBLE_FOLDER_FILE_LABELS;
  return (
    <ul>
      {files.slice(0, MAX_VISIBLE_FOLDER_FILE_LABELS).map((file, index) => {
        const kind = file.change;
        const filePreviews = previews.filter((item) => item.label === file.label && item.change === file.change);
        const count = filePreviews.length;
        return (
          <li key={index}>
            <div>
              {t`${{ file: isolate(file.label) }}: ${select(kind, {
                changed: 'changed',
                removed: 'removed',
                added: 'added',
                other: 'changed',
              })}`}
            </div>
            {filePreviews.map((preview, previewIndex) => {
              const position = previewIndex + 1;
              return (
                <section
                  className="folder-file-preview"
                  key={preview.path}
                  role="region"
                  aria-label={accessibleText(
                    count > 1
                      ? t`Changes for ${{ file: isolate(file.label) }}, file ${{ position }} of ${{ count }}`
                      : t`Changes for ${{ file: isolate(file.label) }}`,
                  )}
                >
                  <p className="field-note">
                    {count > 1 ? t`File ${{ position }} of ${{ count }} · − In the folder · + In this tab` : t`− In the folder · + In this tab`}
                  </p>
                  <pre className="folder-diff">
                    {preview.lines.map((line, lineIndex) => {
                      const marker = DIFF_MARKERS[line.kind] ?? '… ';
                      return <span className={`folder-diff-line is-${line.kind}`} key={lineIndex}>{marker}{line.text || ' '}{'\n'}</span>;
                    })}
                  </pre>
                </section>
              );
            })}
          </li>
        );
      })}
      {files.length > MAX_VISIBLE_FOLDER_FILE_LABELS ? (
        <li className="field-note">
          {plural(hiddenLabels, { one: '# more changed file label is not shown.', other: '# more changed file labels are not shown.' })}
        </li>
      ) : null}
      {omittedPreviews > 0 ? (
        <li className="field-note">
          {plural(omittedPreviews, {
            one: 'Detailed comparisons for # more file are not shown to keep the question manageable.',
            other: 'Detailed comparisons for # more files are not shown to keep the question manageable.',
          })}
        </li>
      ) : null}
    </ul>
  );
}

/** The question a stopped folder save asks, in the words the writer needs to answer it. */
function folderQuestion({
  reason,
  files,
  previews,
  omittedPreviews,
  partial,
  after,
  removed,
}: Pick<FolderOffer, 'reason' | 'files' | 'previews' | 'omittedPreviews' | 'partial' | 'after' | 'removed'>): {
  readonly title: string;
  readonly body: ReactNode;
  readonly confirm: string;
  /** Whether the question offers "Save as a new folder…" before its confirm. */
  readonly newFolder: boolean;
} {
  if (reason === 'files') {
    return {
      title: t`Some documents in this folder changed since Caotang last saved them`,
      body: (
        <>
          {partial ? (
            <p>
              <Trans>
                Another program changed these files in the folder while Caotang was saving, so the save stopped part way. The files before
                them were saved, and these were not:
              </Trans>
            </p>
          ) : null}
          {after ? (
            <p>
              <Trans>
                Another program changed these files in the folder while Caotang was saving. The save was written, and the folder now holds
                that program’s version of them:
              </Trans>
            </p>
          ) : null}
          {changedFilesList(files, previews, omittedPreviews)}
          <p>
            <Trans>
              Saving writes this tab’s version over them. The folder’s version is kept first, in <code>.caotang-backup</code> in the folder,
              so if you need anything from it, copy it from there.
            </Trans>
          </p>
        </>
      ),
      confirm: t`Save over them`,
      newFolder: true,
    };
  }
  if (reason === 'locked') {
    return {
      title: t`Another program may be using this folder`,
      body: after ? (
        <p>
          <Trans>
            A lock file appeared in this folder while Caotang was saving, so another program, such as the Caotang MCP server, may have read
            the folder part way through the save. The save was written. Saving again now can overwrite what that program writes. Save again
            anyway?
          </Trans>
        </p>
      ) : (
        <p>
          <Trans>
            A lock file in this folder says that another program, such as the Caotang MCP server, may be using it, or that server could
            not be paused for this save. Saving now can overwrite what that program has written. If no such program is running, the lock
            was left behind when one closed. Save anyway?
          </Trans>
        </p>
      ),
      confirm: t`Save anyway`,
      newFolder: false,
    };
  }
  if (reason === 'changed' && removed) {
    return {
      title: t`This folder’s caotang.json was removed`,
      body: (
        <>
          <p>
            <Trans>
              Another program removed <code>caotang.json</code> from this folder after Caotang last loaded or saved it, so nothing was
              written.
            </Trans>
          </p>
          <p>
            <Trans>
              Saving here writes <code>caotang.json</code> back into the folder from this tab, with the project as this tab holds it.
            </Trans>
          </p>
          {changedFilesList(files, previews, omittedPreviews)}
        </>
      ),
      confirm: t`Write it back`,
      newFolder: false,
    };
  }
  if (reason === 'changed') {
    return {
      title: t`This folder changed since Caotang last saved it`,
      body: (
        <>
          <p>
            {after ? (
              <Trans>
                <code>caotang.json</code> in this folder was changed by another program while Caotang was saving it, so the folder now holds
                that program’s version.
              </Trans>
            ) : (
              <Trans>
                <code>caotang.json</code> in this folder was changed by another program after Caotang last loaded or saved it, so nothing
                was written.
              </Trans>
            )}
          </p>
          <p>
            <Trans>
              To see the folder’s newer copy, go to Projects and open the folder again: it opens as a separate project. Saving here writes <code>caotang.json</code> from this tab, and an older one that is there is kept as a backup.
            </Trans>
          </p>
          {changedFilesList(files, previews, omittedPreviews)}
        </>
      ),
      confirm: t`Save over it`,
      newFolder: false,
    };
  }
  if (reason === 'earlier') {
    return {
      title: t`This folder holds an earlier save of this project`,
      body: (
        <p>
          <Trans>
            Caotang has no record of what this folder held when this project was last saved there, so it can’t tell which documents changed
            since. Saving writes this tab’s version over the folder’s documents. The folder’s version of each one it replaces is kept in <code>.caotang-backup</code> in the folder, and an older <code>caotang.json</code> is kept as a backup of its own, so if you need anything from it, copy it from there.
          </Trans>
        </p>
      ),
      confirm: t`Save over it`,
      newFolder: true,
    };
  }
  return {
    title: t`This folder already holds another project`,
    body: (
      <p>
        <Trans>
          Saving here replaces that project’s <code>caotang.json</code> and any of its documents that share an id with this one. Caotang
          keeps a backup of that <code>caotang.json</code>, and copies each document it replaces to <code>.caotang-backup</code> in the
          folder.
        </Trans>
      </p>
    ),
    confirm: t`Save over it`,
    newFolder: true,
  };
}

/**
 * The question "Save as a new folder…" asks when the folder the writer picked is not empty: a new folder for this project must hold
 * nothing yet, so no file of another project or program is written over.
 */
function notEmptyQuestion(name: string): { readonly title: string; readonly body: ReactNode } {
  // Isolated once, and named, so the catalogue holds `{folderName}` rather than a positional `{0}`.
  const folderName = isolate(name);
  return {
    title: t`That folder is not empty`,
    body: (
      <p>
        <Trans>
          The folder “{folderName}” already has files in it, so nothing was saved there. A new folder for this project must be empty.
          Choose another folder, or make an empty one in the folder picker.
        </Trans>
      </p>
    ),
  };
}
