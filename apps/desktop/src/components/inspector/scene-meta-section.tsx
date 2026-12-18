/**
 * The scene declarations section of the inspector (../InspectorSections.tsx): the POV, day offset and duration fields, the
 * story part select, timeline mode and dialogue container, the scene follows and expected-present chips, and the thread and
 * knowledge editors. Nothing here is inferred from the text; every change is a scene-meta patch sent through the command bus.
 */
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';
import { DAY_OFFSET_LIMIT, TIMELINE_MODES, isDayOffset, type ScenePatch } from '@caotang/bus';
import type { TreeNode } from '@caotang/store';
import { succeeded } from '../actions.js';
import { afterCandidates, dayLabel, dialogueContainerChoices, modeLabel, povCandidates, sceneMetaOf } from '../../app/findings-model.js';
import { accessibleText } from '../../i18n/accessible-text.js';
import { UserText } from '../../i18n/UserText.js';
import { isImeEnter } from '../../app/keymap.js';
import type { ProjectSession } from '../../app/session.js';
import { useStoreDraft } from '../store-draft.js';
import { useReport, useSession } from '../shared.js';
import { byNameOf } from './by-name.js';
import { KnowledgeEditor } from './knowledge-editor.js';
import { StoryPartSelect } from './story-part.js';
import { ThreadsEditor } from './threads-editor.js';

/* lingui-set comment="Names, titles, notes and thread handles are writer content. kind is a stored document or knowledge-relation token; count is the number of mentions." */

export function SceneMetaSection({ session, node }: { session: ProjectSession; node: TreeNode }): ReactNode {
  useSession(session);
  useLingui();
  const report = useReport();
  const meta = sceneMetaOf(session.coherenceFile(), node.id);
  const entries = session.mentions.entriesOf(session.state);
  const characters = povCandidates(entries, session.state.manifest.project.language);
  const documents = afterCandidates(session.state, node.id);
  const afterTitles = (meta.after ?? []).map((id) => ({ id, title: documents.find((doc) => doc.id === id)?.title ?? t`a document that is gone` }));
  const expected = (meta.expectedPresent ?? []).map((id) => ({ id, name: entries.find((entry) => entry.id === id)?.name ?? t`an entry that is gone` }));
  const dialogue = dialogueContainerChoices(session.state, meta.dialogueContainer);
  const apply = (patch: ScenePatch): void => void succeeded(session.dispatch('coherence.setSceneMeta', { docId: node.id, patch }), report);
  return (
    <details className="inspector-section scene-meta" data-testid="scene-meta">
      <summary className="field-label"><Trans>Scene declarations</Trans></summary>
      <p className="field-note"><Trans>Only what you declare here is checked. Nothing is inferred from the text.</Trans></p>
      <label className="scene-field">
        <span><Trans>Point of view</Trans></span>
        <select aria-label={t`Point of view`} value={meta.pov ?? ''} onChange={(event) => apply({ pov: event.target.value === '' ? null : event.target.value })}>
          <option value=""><Trans>No point of view declared</Trans></option>
          {characters.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
      </label>
      <NumberField label={t`Day offset`} value={meta.dayOffset} signed onCommit={(value) => apply({ dayOffset: value })} />
      <p className="field-note" data-testid="day-offset-note">{dayOffsetNote(meta.dayOffset)}</p>
      <NumberField label={t`Duration in days`} value={meta.durationDays} onCommit={(value) => apply({ durationDays: value })} />
      <StoryPartSelect session={session} node={node} />
      <label className="scene-field">
        <span><Trans>Timeline mode</Trans></span>
        <select aria-label={t`Timeline mode`} value={meta.timelineMode ?? 'linear'} onChange={(event) => apply({ timelineMode: event.target.value })}>
          {TIMELINE_MODES.map((mode) => <option key={mode} value={mode}>{modeLabel(mode)}</option>)}
        </select>
      </label>
      <label className="scene-field">
        <span><Trans>Dialogue container</Trans></span>
        <select aria-label={t`Dialogue container`} value={meta.dialogueContainer ?? ''} onChange={(event) => apply({ dialogueContainer: event.target.value === '' ? null : event.target.value })}>
          <option value=""><Trans>No dialogue container linked</Trans></option>
          {dialogue.missing && meta.dialogueContainer !== undefined ? <option value={meta.dialogueContainer}><Trans>A container that is missing</Trans></option> : null}
          {dialogue.containers.map((container) => <option key={container.id} value={container.id}>{container.title}</option>)}
        </select>
      </label>
      {dialogue.missing ? <p className="field-note" data-testid="dialogue-container-missing">
        <Trans>The linked dialogue container is archived, outside the manuscript or gone, so this scene is not compared with it.</Trans>{' '}
        <button type="button" onClick={() => apply({ dialogueContainer: null })}><Trans>Clear the link</Trans></button>
      </p> : <p className="field-note"><Trans>A screenplay scene is compared with its linked dialogue on speakers only.</Trans></p>}
      <ChipList label={t`Follows these scenes`} items={afterTitles} addLabel={t`Add a scene this follows`} placeholder={t`Add a scene this follows…`}
        candidates={documents.filter((doc) => !(meta.after ?? []).includes(doc.id)).map((doc) => ({ id: doc.id, label: doc.title }))}
        onAdd={(id) => apply({ after_add: [id] })} onRemove={(id) => apply({ after_remove: [id] })} removeLabel={(title) => accessibleText(t`Stop following ${{ title }}`)} />
      <ChipList label={t`Expected to appear`} items={expected.map((item) => ({ id: item.id, title: item.name }))} addLabel={t`Add an entry expected here`} placeholder={t`Add an entry expected here…`}
        candidates={entries.filter((entry) => !(meta.expectedPresent ?? []).includes(entry.id)).sort(byNameOf(session.state.manifest.project.language)).map((entry) => ({ id: entry.id, label: entry.name }))}
        onAdd={(id) => apply({ expectedPresent_add: [id] })} onRemove={(id) => apply({ expectedPresent_remove: [id] })} removeLabel={(title) => accessibleText(t`Stop expecting ${{ title }}`)} />
      <ThreadsEditor key={node.id} threads={meta.threads ?? []} documents={documents} apply={apply} />
      <KnowledgeEditor learns={meta.learns ?? []} knows={meta.knows ?? []} entries={entries} facts={session.coherenceFile()?.knowledge ?? []} projectLanguage={session.state.manifest.project.language} apply={apply} />
    </details>
  );
}

/** The line under the day field (coherence.md §8): what day 0 is while none is declared, else the day as the writer reads it. */
function dayOffsetNote(day: number | undefined): string {
  if (day === undefined) return t`Day 0 is the story’s reference day. Use a minus sign for days before it, such as a prologue.`;
  const reading = dayLabel(day);
  return day < 0
    ? t({ message: `${reading}, before day 0.`, comment: 'The value is a day reading such as “Day −14”.' })
    : t({ message: `${reading}.`, comment: 'The value is a day reading such as “Day 3”.' });
}

/**
 * A whole-number field. A day may be negative, within the one limit the patch and the file share (coherence.md §5.2.2); a
 * duration is zero or more. An entry the rule would refuse is put back, never sent.
 */
function NumberField({ label, value, signed = false, onCommit }: {
  label: string;
  value: number | undefined;
  signed?: boolean;
  onCommit: (value: number | null) => void;
}): ReactNode {
  const draft = useStoreDraft(value === undefined ? '' : String(value));
  const commit = (): void => {
    const trimmed = draft.value.trim().replace(/^\u2212/, '-');
    if (trimmed === '') {
      if (value !== undefined) onCommit(null);
      return;
    }
    const parsed = Number(trimmed) + 0;
    if (signed ? !isDayOffset(parsed) : !Number.isInteger(parsed) || parsed < 0) { draft.reset(); return; }
    if (parsed !== value) onCommit(parsed);
  };
  return (
    <label className="scene-field">
      <span>{label}</span>
      <input type="number" {...(signed ? { min: -DAY_OFFSET_LIMIT, max: DAY_OFFSET_LIMIT } : { min: 0 })} step={1} aria-label={accessibleText(label)} value={draft.value} onChange={(event) => draft.change(event.target.value)} onBlur={commit} onKeyDown={(event) => {
        if (event.key === 'Enter' && !isImeEnter(event.nativeEvent)) commit();
      }} />
    </label>
  );
}

function ChipList({ label, items, addLabel, placeholder, candidates, onAdd, onRemove, removeLabel }: {
  label: string;
  items: readonly { readonly id: string; readonly title: string }[];
  addLabel: string;
  placeholder: string;
  candidates: readonly { readonly id: string; readonly label: string }[];
  onAdd: (id: string) => void;
  onRemove: (id: string) => void;
  removeLabel: (title: string) => string;
}): ReactNode {
  return (
    <div className="scene-chips">
      <p className="field-label">{label}</p>
      <ul className="keyword-list" aria-label={accessibleText(label)}>
        {items.length === 0 ? <li className="field-note"><Trans>None declared.</Trans></li> : null}
        {items.map((item) => <li key={item.id} className="chip chip-keyword">
          <span><UserText value={item.title} /></span>
          <button type="button" className="chip-remove" aria-label={removeLabel(item.title)} onClick={() => onRemove(item.id)}>×</button>
        </li>)}
      </ul>
      {candidates.length > 0 ? <select aria-label={accessibleText(addLabel)} value="" onChange={(event) => { if (event.target.value !== '') onAdd(event.target.value); }}>
        <option value="">{placeholder}</option>
        {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.label}</option>)}
      </select> : null}
    </div>
  );
}
