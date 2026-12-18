/**
 * Owns the Home screen's lifecycle action vocabulary: the `HomeAction` token, the busy line and
 * failure sentence each action shows through the catalogue, and the error-text helper the Home
 * handlers read. Home.tsx renders these; nothing here touches state or the store.
 */
/* lingui-set comment="Interpolated values: action, documents, error, file, folder, name, project, title, words" */

import { select, t } from '@lingui/core/macro';

/** One lifecycle action, as a token: its busy line and its failure sentence are each one catalogue message. */
export type HomeAction =
  | 'creating'
  | 'openingProject'
  | 'openingDemo'
  | 'makingBundle'
  | 'renamingProject'
  | 'openingFolder'
  | 'importingBundle'
  | 'recovering'
  | 'removing';

/** What the writer reads while an action runs. */
export function busyText(action: HomeAction): string {
  switch (action) {
    case 'creating':
      return t`Creating the project`;
    case 'openingProject':
    case 'openingDemo':
      return t`Opening the project`;
    case 'makingBundle':
      return t`Making the bundle`;
    case 'renamingProject':
      return t`Renaming the project`;
    case 'openingFolder':
      return t`Opening the folder`;
    case 'importingBundle':
      return t`Importing the bundle`;
    case 'recovering':
      return t`Recovering the project`;
    case 'removing':
      return t`Removing the project`;
  }
}

/** What the writer reads when an action fails: the action's own name is inside the sentence, not glued to it. */
export function failedText(action: Exclude<HomeAction, 'openingDemo'>, error: string): string {
  return t`${select(action, {
    creating: 'Creating the project',
    openingProject: 'Opening the project',
    makingBundle: 'Making the bundle',
    renamingProject: 'Renaming the project',
    openingFolder: 'Opening the folder',
    importingBundle: 'Importing the bundle',
    recovering: 'Recovering the project',
    removing: 'Removing the project',
    other: 'That action',
  })} did not finish: ${{ error }}`;
}

/** The sentence to show for a thrown failure: its message when it is an Error, the value itself otherwise. */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
