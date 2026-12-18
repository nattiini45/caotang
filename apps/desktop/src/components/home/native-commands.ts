/**
 * Owns the Home screen's answer to native commands — the application menu, a `caotang://` link
 * or the operating system asking for a new project, a folder, a project or Settings while the
 * projects list is showing (desktop.md §Native menus, §Deep links and folder handoff). The
 * workspace answers the actions that need a project; this answers the ones that need none, and
 * the two sentences an answer starts with. Home.tsx subscribes and passes its own actions through
 * `HomeNativeCommandDeps`.
 */

import type { NativeCommand } from '../../../../desktop-shell/src/os-contract.cjs';
import { nativeRefusalSentence } from '../../app/native-os.js';
import type { SettingsSection } from '../LazySettings.js';

/** What Home hands the native-command switch: its focus target, its lifecycle actions and its Settings and notice setters. */
export interface HomeNativeCommandDeps {
  readonly focusName: () => void;
  readonly openFolder: () => void;
  readonly openNativeById: (id: string) => void;
  readonly openSettings: (section: SettingsSection) => void;
  readonly notice: (text: string) => void;
}

/** Runs the command if the projects list can answer it; commands that need an open project are ignored here. */
export function homeNativeCommand(command: NativeCommand, deps: HomeNativeCommandDeps): void {
  switch (command.kind) {
    case 'new-project':
      deps.focusName();
      return;
    case 'open-folder':
      deps.openFolder();
      return;
    case 'open-project':
      deps.openNativeById(command.folder.id);
      return;
    case 'settings':
      // Settings is open here too, so the menu's item means something on this screen as well.
      deps.openSettings('providers');
      return;
    case 'refused':
      deps.notice(nativeRefusalSentence(command.reason));
      return;
    default:
      return;
  }
}
