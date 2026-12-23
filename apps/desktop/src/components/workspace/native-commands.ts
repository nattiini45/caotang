/**
 * What the native menu asked for while a project is open (../Workspace.tsx, desktop.md §Native menus): compile, export
 * bundle, settings, undo, focus mode, going to a view or a rail tab, and the refusal of an open-project request answered
 * where the writer is. The view and tab moves go through the shell's navigation helpers (shell/navigation.ts); every
 * command calls a handler the workspace passes in.
 */
import { t } from '@lingui/core/macro';

import type { NativeCommand } from '../../../../desktop-shell/src/os-contract.cjs';
import { nativeRefusalSentence } from '../../app/native-os.js';
import type { Report } from '../shared.js';
import { chooseView, showSidebarTab } from '../shell/navigation.js';
import type { ModernView } from '../shell/modern/layout.js';
import type { RailTab, ShellView } from '../shell/regions.js';

/* lingui-set comment="Interpolated values: backup, badge, count, descendants, documents, error, file, folder, folderName, kind, label, position, shortcut, title, words" */

export interface NativeCommandDeps {
  readonly report: Report;
  readonly view: ShellView;
  readonly compile: () => void;
  readonly exportBundle: () => void;
  readonly settings: () => void;
  readonly undo: () => void;
  readonly toggleFocus: () => void;
}

/** The handler `useNativeCommands` receives in Workspace. */
export function nativeCommands(deps: NativeCommandDeps): (command: NativeCommand) => void {
  const { report, view, compile, exportBundle, settings, undo, toggleFocus } = deps;
  return (command: NativeCommand): void => {
    if (command.kind === 'refused') {
      report({ text: nativeRefusalSentence(command.reason), tone: 'info' });
      return;
    }
    const toView = (to: ModernView) => () => chooseView(view, to);
    const toTab = (to: RailTab | 'agent') => () => showSidebarTab(view, to);
    const commands: Partial<Record<NativeCommand['kind'], () => void>> = {
      compile,
      'export-bundle': exportBundle,
      settings,
      undo,
      'focus-mode': toggleFocus,
      'go-write': toView('write'),
      'go-board': toView('board'),
      'go-timeline': toView('timeline'),
      'go-codex': toView('codex'),
      'go-pictures': toView('pictures'),
      'go-binder': toTab('binder'),
      'go-findings': toTab('findings'),
      'go-activity': toTab('agent'),
      'open-project': () => report({ text: t`Close this project before opening another one from a link.`, tone: 'info' }),
    };
    commands[command.kind]?.();
  };
}
