/**
 * One annotation of a source as the reader's list and the inspector's list draw it (sources-and-evidence.md §2.7, §5): its quoted
 * passage, its page and the actions the surrounding view offers for it, and its note. The two views differ only in which buttons
 * they put in the meta row and whether the reader's note editor follows, so both render this item.
 */

import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import type { SourceAnnotation } from '@caotang/sources';

/* lingui-set comment="A source annotation's row. Interpolated values: number is the page number." */

export function SourceAnnotationItem({
  annotation,
  actions,
  children,
}: {
  readonly annotation: SourceAnnotation;
  /** The actions after the page label: Go to passage and whatever else the surrounding view offers. */
  readonly actions: ReactNode;
  /** Anything the view draws under the note, such as the reader's note editor. */
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <li>
      <blockquote>{annotation.anchor.exact}</blockquote>
      <div className="source-annotation-meta">
        {'page' in annotation.anchor.address ? <span>{t`Page ${{ number: annotation.anchor.address.page + 1 }}`}</span> : null}
        {'block' in annotation.anchor.address ? <span>{t`Block ${{ number: annotation.anchor.address.block.replace(/^b_/u, '') }}`}</span> : null}
        {actions}
      </div>
      {annotation.note === undefined ? null : <p>{annotation.note}</p>}
      {children}
    </li>
  );
}
