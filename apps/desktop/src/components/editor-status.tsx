/**
 * The editor's status line (ui-modules.md §1, goals-progress.md §2.1, §4): the word count, the footnote button, the daily
 * target's quick set, and the save state with its conflict warning. It sits inside the editor column below the scene's text
 * and the ghost bar; the footnote lands in the mounted editor, and a refusal is said through the pane's `report`.
 */
/* lingui-set comment="The editor's status line, below the ghost bar." */

import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import type { AutosaveStatus } from '@caotang/store';
import type { TiptapEditorInstance } from '@caotang/editor/tiptap';

import { wordsLabel } from '../app/counts.js';
import { hostedTargetFor } from '../app/hosted-target-registry.js';
import { saveConflictWords } from '../app/save-conflict.js';
import type { TargetProgress } from '../app/session-progress.js';
import { TargetQuickSet } from './TargetQuickSet.js';
import type { Report } from './report.js';

export interface EditorStatusProps {
  readonly editor: TiptapEditorInstance | null;
  readonly words: number;
  readonly target: TargetProgress;
  readonly onSetTarget: (words: number) => void;
  readonly save: AutosaveStatus;
  readonly saveState: AutosaveStatus['state'];
  readonly projectId: string;
  readonly report: Report;
}

export function EditorStatus({ editor, words, target, onSetTarget, save, saveState, projectId, report }: EditorStatusProps): ReactNode {
  return (
    <footer className="editor-status" aria-label={t`Document status`}>
      <span className="editor-count">{wordsLabel(words)}</span>
      {editor !== null ? (
        <button
          type="button"
          className="button is-quiet editor-footnote"
          aria-keyshortcuts="Control+Shift+6 Meta+Shift+6"
          title={t`Add a footnote at the caret (Ctrl+Shift+6). The same keys in a note go back to the text.`}
          onClick={() => {
            // The command refuses where a footnote cannot go (inside a note, or where the block takes no marker); say so.
            if (!editor.insertFootnote()) {
              report({ text: t`A footnote can’t be added here. Put the caret in the text, outside a note, and try again.`, tone: 'info' });
            }
            editor.focus();
          }}
        >
          <Trans>Add footnote</Trans>
        </button>
      ) : null}
      <TargetQuickSet progress={target} onSetTarget={onSetTarget} />
      {(saveState === 'conflict' || save.lastError !== null || save.dirty || hostedTargetFor(projectId) === null) && (
        <span className={`editor-save${saveState === 'conflict' ? ' load-banner' : ''}`} aria-live="polite" data-testid="document-save-state" data-state={saveState}>
          {saveState === 'conflict'
            ? saveConflictWords()
            : save.lastError !== null
            ? t`Not saved yet. Your words are in this tab; they will be written again on the next change.`
            : save.dirty
              ? t`Saving…`
              : t`Saved`}
        </span>
      )}
    </footer>
  );
}
