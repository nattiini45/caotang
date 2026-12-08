import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';

import { Menu, MenuContent, MenuItem } from '@ui-sdk/react/menu';

/**
 * The manuscript selection's menu (sources-and-evidence.md §4.1), lazy-loaded: the editor itself is first-load code, so the
 * menu arrives only when the writer first opens it. The plain host div owns the surface meanwhile, and this popup is the
 * whole of the ui-sdk menu — the trigger wiring is an event handler on that div, because the trigger element must never be
 * swapped out from under the mounted editor. Cut and Copy run through the editor like the keyboard shortcuts, so undo and
 * the clipboard behave the same; Paste stays on the keyboard.
 */
export default function EditorPassageMenu({
  open,
  onOpenChange,
  anchor,
  onCut,
  onCopy,
  onDiscuss,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly anchor: { readonly getBoundingClientRect: () => DOMRect };
  readonly onCut: () => void;
  readonly onCopy: () => void;
  readonly onDiscuss: () => void;
}): ReactNode {
  useLingui();
  return (
    <Menu open={open} onOpenChange={onOpenChange} onAction={(value) => {
      if (value === 'cut') onCut();
      if (value === 'copy') onCopy();
      if (value === 'discuss') onDiscuss();
    }}>
      <MenuContent className="editor-passage-menu" aria-label={t`Selected passage`} anchor={anchor}>
        <MenuItem value="cut"><Trans>Cut</Trans></MenuItem>
        <MenuItem value="copy"><Trans>Copy</Trans></MenuItem>
        <MenuItem value="discuss"><Trans>Discuss selection</Trans></MenuItem>
      </MenuContent>
    </Menu>
  );
}
