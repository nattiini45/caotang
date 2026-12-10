/**
 * The status and label pickers' entries (ui-modules §2.2: "vocabulary picker"), which the binder's chips and the inspector's
 * pickers both open: each term, then "No status" or "No label", then "+ Add", which opens the vocabulary editor. With no label
 * yet, "+ Add" is the only entry.
 */

import { t } from '@lingui/core/macro';
import type { VocabularyKind } from '@caotang/bus';
import type { VocabularyTerm } from '@caotang/store';

import { openDialog } from './dialog-requests.js';
import type { MenuItem } from './shared.js';

export function vocabularyItems(
  kind: VocabularyKind,
  terms: readonly VocabularyTerm[],
  current: string | null,
  choose: (id: string | null) => void,
  separateAdd = terms.length > 0,
): MenuItem[] {
  const add: MenuItem = {
    key: `${kind}-add`,
    label: kind === 'status' ? t`+ Add status…` : t`+ Add label…`,
    separatorBefore: separateAdd,
    onSelect: () => openDialog({ kind: 'vocabulary', term: kind }),
  };
  if (kind === 'label' && terms.length === 0) return [add];
  return [
    ...terms.map((term) => ({ key: `${kind}-${term.id}`, label: term.name, checked: current === term.id, onSelect: () => choose(term.id) })),
    {
      key: `${kind}-none`,
      label: kind === 'status' ? t`No status` : t`No label`,
      checked: current === null,
      separatorBefore: true,
      onSelect: () => choose(null),
    },
    add,
  ];
}
