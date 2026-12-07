/**
 * The inspector's re-extraction section (sources-and-evidence.md §5.4), lazy so the shelf chunk does not carry it:
 * the host re-reads the stored bytes in the worker, the count the confirmation names comes from the pure ladder
 * over both projections, and only the writer's confirmation dispatches the command.
 */

import { Button } from '@ui-sdk/react/button';
import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import type { Source, SourceAnnotation } from '@caotang/sources';

import type { ProjectSession } from '../app/session.js';
import { explain } from './actions.js';
import { useReport } from './shared.js';
import { errorText } from './source-shelf-format.js';

/* lingui-set comment="The Sources inspector. count is a number of annotations or pages." */

function RetextCount({ total, changesStatus }: { readonly total: number; readonly changesStatus: number }): ReactNode {
  const annotations = plural(total, { one: '# annotation', other: '# annotations' });
  if (changesStatus === 0) {
    return <p>{t`Re-extracting re-verifies ${annotations} against the new text; none would change status.`}</p>;
  }
  const changes = plural(changesStatus, { one: '# would change status', other: '# would change status' });
  return <p>{t`Re-extracting re-verifies ${annotations} against the new text; ${changes}.`}</p>;
}

export function SourceRetextSection({ session, source, annotations }: { readonly session: ProjectSession; readonly source: Source; readonly annotations: readonly SourceAnnotation[] }): ReactNode {
  useLingui();
  const report = useReport();
  const [retext, setRetext] = useState<
    | { readonly phase: 'idle' }
    | { readonly phase: 'reading' }
    | { readonly phase: 'confirm'; readonly stagingId: string; readonly changesStatus: number; readonly total: number }
    | { readonly phase: 'applying' }
  >({ phase: 'idle' });
  const [retextKey, setRetextKey] = useState(source.id);
  if (retextKey !== source.id) {
    setRetextKey(source.id);
    setRetext({ phase: 'idle' });
  }

  const startRetext = async (): Promise<void> => {
    if (retext.phase !== 'idle' || source.file === undefined) return;
    setRetext({ phase: 'reading' });
    try {
      const { planSourceRetext } = await import('./source-retext-plan.js');
      const preview = await planSourceRetext(session, source, annotations, t`The file for this source is not in the project.`);
      if (preview.kind === 'scan') {
        report({ text: t`The re-extraction found no text, so nothing changed.`, tone: 'error' });
        setRetext({ phase: 'idle' });
        return;
      }
      if (preview.kind === 'unreadable-projection') {
        session.discardStagedSources([preview.stagingId]);
        report({ text: t`The stored projection could not be read, so nothing changed.`, tone: 'error' });
        setRetext({ phase: 'idle' });
        return;
      }
      setRetext({ phase: 'confirm', stagingId: preview.stagingId, changesStatus: preview.changesStatus, total: annotations.length });
    } catch (error) {
      report({ text: errorText(error), tone: 'error' });
      setRetext({ phase: 'idle' });
    }
  };

  const confirmRetext = async (): Promise<void> => {
    if (retext.phase !== 'confirm') return;
    const stagingId = retext.stagingId;
    setRetext({ phase: 'applying' });
    try {
      const outcome = await session.retextSource({ sourceId: source.id, stagingId });
      if (!outcome.ok) {
        report({ text: explain(outcome.error), tone: 'error' });
        session.discardStagedSources([stagingId]);
      }
    } catch (error) {
      report({ text: errorText(error), tone: 'error' });
      session.discardStagedSources([stagingId]);
    } finally {
      setRetext({ phase: 'idle' });
    }
  };

  const cancelRetext = (): void => {
    if (retext.phase === 'confirm') session.discardStagedSources([retext.stagingId]);
    setRetext({ phase: 'idle' });
  };

  return (
    <section className="source-inspector-retext">
      <h3><Trans>Text extraction</Trans></h3>
      {retext.phase === 'confirm' ? (
        <div className="source-retext-confirm" role="group" aria-label={t`Confirm re-extraction`}>
          {retext.total === 0 ? (
            <p><Trans>Re-extracting reads the text again with this version of Caotang. This source has no annotations to re-check.</Trans></p>
          ) : (
            <RetextCount total={retext.total} changesStatus={retext.changesStatus} />
          )}
          <div className="source-retext-actions">
            <Button onClick={() => void confirmRetext()} pendingAnnouncement={t`Re-extracting`}><Trans>Re-extract</Trans></Button>
            <Button onClick={cancelRetext}><Trans>Cancel</Trans></Button>
          </div>
        </div>
      ) : (
        <Button onClick={() => void startRetext()} disabled={retext.phase !== 'idle'} pendingAnnouncement={t`Re-extracting`}><Trans>Re-extract text</Trans></Button>
      )}
    </section>
  );
}
