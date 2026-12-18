/**
 * The Findings tab's scan notices: the hall's suggestion to turn its checks on, and the card that
 * says a scan is running with its Cancel scan action. Composed by `components/FindingsPanel.tsx`.
 */
/* lingui-set comment="Counts describe findings, citations, documents or model calls. Dates are formatted timestamps. Titles, evidence, errors and model notes are supplied values, not translated prose." */

import type { ReactNode } from 'react';
import { plural, t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { Button } from '@ui-sdk/react/button';
import type { DeterministicCheckId } from '@caotang/coherence';
import { panelState } from '../../app/panel-state.js';
import { PanelGlyph as Icon } from '../panel-glyph.js';

/** The hall's checks banner, in one sentence: what turning them on would add to every scan of this project. */
function hallChecksOfferText(count: number): string {
  return plural(count, {
    one: 'This project’s hall suggests a check that is not on yet. Turning it on adds its findings to every scan of this project.',
    other: 'This project’s hall suggests # checks that are not on yet. Turning them on adds their findings to every scan of this project.',
  });
}

/** The hall's own suggestion, offered once (halls.md §10). */
export function HallChecksOffer({ hallChecks }: { readonly hallChecks: { readonly suggested: readonly DeterministicCheckId[]; readonly answer: (used: boolean) => void } }): ReactNode {
  useLingui();
  return (
    // The hall's own suggestion, offered once (halls.md §10): the checks are app settings, so this is one banner that writes them only
    // when the writer takes it, and "not now" is an answer that closes the question for this project.
    <section className="findings-plan findings-hall-checks" aria-label={t`Checks this project’s hall suggests`} data-testid="hall-checks-banner">
      <p className="finding-message">
        {hallChecksOfferText(hallChecks.suggested.length)}
      </p>
      <div className="finding-actions">
        <Button className="button is-primary" onClick={() => hallChecks.answer(true)}><Trans>Use them</Trans></Button>
        <Button className="button is-quiet" onClick={() => hallChecks.answer(false)}><Trans>Not now</Trans></Button>
      </div>
    </section>
  );
}

/** The card a writer sees while the coherence scan runs in the background. */
export function ScanRunning({ onCancel, onFocus, onBlur }: { readonly onCancel: () => void; readonly onFocus: () => void; readonly onBlur: () => void }): ReactNode {
  useLingui();
  return (
    <section className="findings-plan" aria-label={t`The scan in progress`} data-testid="scan-running" {...panelState('loading')}>
      <Icon name="loading" label={t`Scan in progress`} />
      <p className="finding-message" role="status"><Trans>Scanning the manuscript in the background. You can keep writing; the findings appear here when it is done.</Trans></p>
      <div className="finding-actions"><Button className="button" onClick={onCancel} onFocus={onFocus} onBlur={onBlur}><Trans>Cancel scan</Trans></Button></div>
    </section>
  );
}
