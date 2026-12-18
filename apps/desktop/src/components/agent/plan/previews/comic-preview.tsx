/**
 * C6's comic previews on the plan card: every derived page, one lettered page, or the whole
 * pages-to-script change, with the complete before and after values one click away. One of the plan
 * card's step previews, chosen by `step-preview.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import type { ComicPreview } from '@caotang/harness';

import { UserText } from '../../../../i18n/UserText.js';

/** The complete before/after value a comic tool staged, available before approval without a raw-params detour. */
function ComicValueChange({ before, after }: { readonly before: unknown; readonly after: unknown }): ReactNode {
  return (
    <details>
      <summary><Trans>Complete before and after values</Trans></summary>
      <div className="comic-preview-values">
        <pre className="plan-prompt" dir="auto" aria-label={t`Before this step`}>{JSON.stringify(before, null, 2)}</pre>
        <pre className="plan-prompt" dir="auto" aria-label={t`After this step`}>{JSON.stringify(after, null, 2)}</pre>
      </div>
    </details>
  );
}

/** C6's comic cards: every derived page, one lettered page, or the whole pages-to-script change. */
export function ComicPreviewBlock({ view }: { readonly view: ComicPreview }): ReactNode {
  useLingui();
  if (view.kind === 'comic-derive') {
    return (
      <figure className="plan-draft comic-plan" aria-label={t`Comic page derivation`}>
        <figcaption><Trans>Pages derived from “<UserText value={view.script.title} />” for “<UserText value={view.book.title} />”, shown before approval</Trans></figcaption>
        {view.link.before === null ? <p><Trans>This derivation links the script to the book.</Trans></p> : null}
        <ol>
          {view.pages.map((page) => (
            <li key={`${page.pageId ?? 'new'}:${page.number}`} value={page.number}>
              <strong><UserText value={page.title} /></strong>{' '}
              {page.created ? <Trans>(new page)</Trans> : page.changed ? <Trans>(changed)</Trans> : <Trans>(unchanged)</Trans>}
              <p className="muted">
                {t`Panels: ${{ panels: page.panels }}; script lines: ${{ lines: page.lines }}; balloons placed: ${{ placed: page.placed }}; updated: ${{ updated: page.updated }}; removed: ${{ removed: page.removed }}.`}
              </p>
              <ComicValueChange before={page.before} after={page.after} />
            </li>
          ))}
        </ol>
      </figure>
    );
  }
  if (view.kind === 'comic-letter') {
    return (
      <figure className="plan-draft comic-plan" aria-label={t`Comic lettering change`}>
        <figcaption><Trans>Balloons lettered on “<UserText value={view.page.title} />” from “<UserText value={view.script.title} />”, shown before approval</Trans></figcaption>
        <p>
          {t`Script lines: ${{ lines: view.lines }}; balloons placed: ${{ placed: view.placed }}; updated: ${{ updated: view.updated }}.`}
          {view.panel === undefined ? null : <> {t`Panel ${{ panel: view.panel }}.`}</>}
          {view.line === undefined ? null : <> {t`Line ${{ line: view.line }}.`}</>}
        </p>
        <ComicValueChange before={view.before} after={view.after} />
      </figure>
    );
  }
  return (
    <figure className="plan-draft comic-plan" aria-label={t`Comic script change`}>
      <figcaption><Trans>The complete script written from “<UserText value={view.book.title} />”, shown before approval</Trans></figcaption>
      {view.link.created ? <p><Trans>This step creates the script document and links it to the book.</Trans></p> : null}
      <p>{t`Script lines: ${{ lines: view.lines }}; covered lines before: ${{ before: view.coverage.before }}; after: ${{ after: view.coverage.after }}.`}</p>
      <details>
        <summary><Trans>Script before this step</Trans></summary>
        <pre className="plan-prompt" dir="auto">{view.body.before ?? t`No script is linked yet.`}</pre>
      </details>
      <details>
        <summary><Trans>Script after this step</Trans></summary>
        <pre className="plan-prompt" dir="auto">{view.body.after}</pre>
      </details>
      <ul>
        {view.coverage.pages.map((page) => (
          <li key={page.pageId}>{t`Page ${{ number: page.number }}: covered lines ${{ before: page.before }} → ${{ after: page.after }}`}</li>
        ))}
      </ul>
    </figure>
  );
}
