/**
 * The picture board's batch bar (pictures.md §5): what the writer does to every selected picture at once — tag them, place them, store
 * working copies of them, or change the selection. Each change is an `asset.*` command; the bar's own text is view state.
 */

import { plural, t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useState, type ReactNode } from 'react';

import type { ProjectSession } from '../app/session.js';
import { explain } from '../components/actions.js';
import { useReport } from '../components/shared.js';

import { setPictureMeta } from './picture-actions.js';
import { parseTags, placeTargetOf, withTags, type PictureEntry } from './picture-board-model.js';
import { PlaceSelect, TagAdder } from './PictureDetails.js';
import { workingCopyChoiceOf, workingCopyLabel } from './picture-storage-model.js';

/* lingui-set comment="The picture board. Interpolated values: title is a picture's caption or file name, a writer's own text; count and total are numbers." */

export interface BatchBarProps {
  readonly session: ProjectSession;
  readonly entries: readonly PictureEntry[];
  /** The selected pictures the registry still has. The bar shows nothing while there are none, and keeps its typed text. */
  readonly chosen: ReadonlySet<string>;
  readonly shown: readonly PictureEntry[];
  readonly storageBusy: boolean;
  readonly onSelection: (selection: ReadonlySet<string>) => void;
  readonly onWorkingCopies: (ids: readonly string[]) => void;
}

export function BatchBar({ session, entries, chosen, shown, storageBusy, onSelection, onWorkingCopies }: BatchBarProps): ReactNode {
  useLingui();
  const report = useReport();
  const contentLang = session.state.manifest.project.language;
  const [batchTags, setBatchTags] = useState('');
  const [batchTarget, setBatchTarget] = useState('');
  const [tagNote, setTagNote] = useState<string | null>(null);
  if (chosen.size === 0) return null;
  const copyChoice = workingCopyChoiceOf(entries, chosen);
  const chosenCount = chosen.size;

  const tagChosen = (): void => {
    const added = parseTags(batchTags);
    if (added.length === 0) return;
    const targets = entries.filter((entry) => chosen.has(entry.id));
    const plans = targets.map((entry) => ({ entry, plan: withTags(entry.record.tags, added) }));
    const refused = plans.find((planned) => !planned.plan.ok);
    if (refused !== undefined && !refused.plan.ok) {
      setTagNote(`${refused.plan.reason} ${t`No picture was changed.`}`);
      return;
    }
    setTagNote(null);
    let changed = 0;
    for (const { entry, plan } of plans) {
      if (!plan.ok || plan.tags.length === (entry.record.tags ?? []).length) continue;
      if (!setPictureMeta(session, report, entry.id, { tags: plan.tags })) return;
      changed += 1;
    }
    setBatchTags('');
    report({ text: t`${plural(changed, { one: 'Tagged # picture.', other: 'Tagged # pictures.' })}`, tone: 'info' });
  };

  const placeChosen = (): void => {
    if (batchTarget === '') return;
    const target = placeTargetOf(batchTarget);
    let placed = 0;
    let already = 0;
    for (const entry of entries) {
      if (!chosen.has(entry.id)) continue;
      const there = entry.links.some((link) =>
        target.kind === 'project' ? link.target.kind === 'project' : link.target.kind === 'node' && (link.target as { nodeId?: unknown }).nodeId === target.nodeId,
      );
      if (there) {
        already += 1;
        continue;
      }
      const outcome = session.dispatch('asset.link', { assetId: entry.id, target });
      if (!outcome.ok) {
        report({ text: explain(outcome.error), tone: 'error' });
        return;
      }
      placed += 1;
    }
    const sentences: string[] = [];
    if (placed > 0) sentences.push(t`${plural(placed, { one: 'Placed # picture.', other: 'Placed # pictures.' })}`);
    if (already > 0) sentences.push(t`${plural(already, { one: '# picture was already there.', other: '# pictures were already there.' })}`);
    report({ text: sentences.join(' '), tone: 'info' });
    if (placed > 0) setBatchTarget('');
  };

  return (
    <div className="pb-batch" role="group" aria-label={t`Selected pictures`}>
      <strong>{t`${plural(chosenCount, { one: '# picture selected', other: '# pictures selected' })}`}</strong>
      <TagAdder
        line={batchTags}
        onLine={setBatchTags}
        onAdd={tagChosen}
        label={t`Tags to add to the selected pictures, separated by commas`}
        action={<Trans>Tag selected</Trans>}
        lang={contentLang}
      />
      <div className="pb-inline">
        <PlaceSelect state={session.state} label={t`Place the selected pictures on`} value={batchTarget} onChange={setBatchTarget} />
        <button type="button" className="button" disabled={batchTarget === ''} onClick={placeChosen}>
          <Trans>Place selected</Trans>
        </button>
      </div>
      <div className="pb-inline">
        <button type="button" className="button" disabled={copyChoice.ids.length === 0 || storageBusy} onClick={() => onWorkingCopies(copyChoice.ids)}>
          {workingCopyLabel(copyChoice.ids.length)}
        </button>
        {copyChoice.leftOut === null ? null : <span className="field-note">{copyChoice.leftOut}</span>}
      </div>
      <div className="pb-inline">
        <button type="button" className="button is-quiet" onClick={() => onSelection(new Set([...chosen, ...shown.map((entry) => entry.id)]))}>
          <Trans>Select all shown</Trans>
        </button>
        <button type="button" className="button is-quiet" onClick={() => onSelection(new Set())}>
          <Trans>Clear selection</Trans>
        </button>
      </div>
      {tagNote === null ? null : (
        <p className="field-note is-complaint" role="alert">
          {tagNote}
        </p>
      )}
    </div>
  );
}
