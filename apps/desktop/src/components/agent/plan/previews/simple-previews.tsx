/**
 * The plan card's prose, cast and structure previews: what a step will write, as its preview states it
 * before approval (agent-harness §3, rows 7, 9 and 13) — the synopses a batch writes, a codex write's
 * entry changes with their flags, a restructure's tree, the notes diff, the shots a derive creates and
 * the Ink a dialogue step writes. Each is one of the step previews chosen by `step-preview.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { plural, t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import { isolate } from '@caotang/i18n';

import { NEW_ENTRY_FROM, type InkPreviewView, type NotesPreviewView, type ShotsPreviewView, type StepPreviewView } from '../../../../app/plan-preview.js';
import { UserText } from '../../../../i18n/UserText.js';

export function NotesPreview({ view }: { readonly view: NotesPreviewView }): ReactNode {
  useLingui();
  const wordsBefore = view.wordsBefore;
  const wordsAfter = view.wordsAfter;
  return (
    <figure className="plan-draft" aria-label={view.subject === 'notes' ? t`Notes this step writes` : t`Text this step writes`}>
      <figcaption>
        {view.subject === 'notes' ? (
          <Trans>The notes of “<UserText value={view.doc} />”, word by word from the old to the new ({wordsBefore} words to {wordsAfter}), shown before approval</Trans>
        ) : (
          <Trans><UserText value={view.doc} />, word by word from the old to the new ({wordsBefore} words to {wordsAfter}), shown before approval: every later request carries it</Trans>
        )}
      </figcaption>
      <p className="notes-diff">
        {view.segments.map((segment, index) =>
          segment.kind === 'added' ? (
            <ins key={index}>{segment.text}</ins>
          ) : segment.kind === 'removed' ? (
            <del key={index}>{segment.text}</del>
          ) : (
            <span key={index}>{segment.text}</span>
          ),
        )}
      </p>
    </figure>
  );
}

export function ShotsPreview({ view }: { readonly view: ShotsPreviewView }): ReactNode {
  useLingui();
  const shotCount = view.shots.length;
  const folder = isolate(view.folder);
  return (
    <figure className="plan-draft" aria-label={t`Shots this step creates`}>
      <figcaption>
        {t({
          message: plural(shotCount, {
            one: `# shot, in a new folder “${folder}”, shown before approval`,
            other: `# shots, in a new folder “${folder}”, shown before approval`,
          }),
          comment: 'folder is the isolated name of the storyboard folder the derive creates.',
        })}
      </figcaption>
      <ol>
        {/* Each shot is numbered as the derive numbers it, not by its place in the list, so the card and the folder agree. */}
        {view.shots.map((shot) => (
          <li key={`${shot.number}:${shot.title}`} value={shot.number}>
            <strong>{shot.title}</strong>
            {shot.spec === '' ? '' : ` (${shot.spec})`}
          </li>
        ))}
      </ol>
      {view.lines.length > 0 ? (
        <pre className="plan-prompt" aria-label={t`Target tree`}>
          {view.lines.join('\n')}
        </pre>
      ) : null}
      {view.notes.map((note) => (
        <p key={note} className="field-note">
          {note}
        </p>
      ))}
    </figure>
  );
}

export function InkPreview({ view }: { readonly view: InkPreviewView }): ReactNode {
  useLingui();
  return (
    <figure className="plan-draft" aria-label={t`Dialogue this step writes`}>
      <figcaption><Trans>Dialogue this step writes to “<UserText value={view.container} />”, shown before approval</Trans></figcaption>
      <pre className="plan-prompt">{view.ink}</pre>
      {view.warnings.map((warning) => (
        <p key={warning} className="field-note">
          {warning}
        </p>
      ))}
    </figure>
  );
}

type SynopsesPreviewView = Extract<StepPreviewView, { readonly kind: 'synopses' }>;
type CodexPreviewView = Extract<StepPreviewView, { readonly kind: 'codex' }>;
type TreePreviewView = Extract<StepPreviewView, { readonly kind: 'tree' }>;

export function SynopsesPreview({ view }: { readonly view: SynopsesPreviewView }): ReactNode {
  useLingui();
  const synopsisCount = view.rows.length;
  return (
    <figure className="plan-draft" aria-label={t`Synopses this step writes`}>
      <figcaption>{plural(synopsisCount, { one: '# synopsis, shown before approval', other: '# synopses, shown before approval' })}</figcaption>
      <ul>
        {view.rows.map((row, index) => (
          <li key={`${row.doc}:${index}`}>
            <strong><UserText value={row.doc} /></strong>{' '}
            {row.action === 'create'
              ? <Trans>(new, {{ words: row.words }} words): <UserText value={row.synopsis} /></Trans>
              : <Trans>(replaces the current one, {{ words: row.words }} words): <UserText value={row.synopsis} /></Trans>}
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function CodexPreview({ view }: { readonly view: CodexPreviewView }): ReactNode {
  useLingui();
  return (
    <figure className="plan-draft" aria-label={t`Codex entries this step writes`}>
      <figcaption><Trans>What this step writes to the codex</Trans></figcaption>
      <ul>
        {view.entries.map((entry, index) => (
          <li key={`${entry.name}:${index}`}>
            <strong>
              {entry.action === 'create'
                ? <Trans>New entry: <UserText value={entry.name} /></Trans>
                : <Trans>Changes to <UserText value={entry.name} /></Trans>}
            </strong>
            {entry.changes.length > 0 ? (
              <ul>
                {entry.changes.map((change) => (
                  <li key={change.field}>
                    {/* A new entry has no earlier value, so its fields read as "label: value" rather than "(new entry) → value". */}
                    {change.from === NEW_ENTRY_FROM
                      ? t({ message: `${{ field: change.field }}: ${{ to: isolate(change.to) }}`, comment: 'A codex field of a new entry: the field label, then its proposed value (writer content).' })
                      : t({ message: `${{ field: change.field }}: ${{ from: isolate(change.from) }} → ${{ to: isolate(change.to) }}`, comment: 'A codex field change: the field label, the old value, then the new value (writer content).' })}
                  </li>
                ))}
              </ul>
            ) : null}
            {entry.attached.length > 0 ? <p><Trans>Attached to <UserText value={entry.attached.join(', ')} /></Trans></p> : null}
            {entry.detached.length > 0 ? <p><Trans>Taken off <UserText value={entry.detached.join(', ')} /></Trans></p> : null}
            {entry.flags.map((flag) => (
              <span key={flag} className="badge is-warn">
                {flag}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </figure>
  );
}

export function TreePreview({ view }: { readonly view: TreePreviewView }): ReactNode {
  useLingui();
  return (
    <figure className="plan-draft" aria-label={t`Tree this step changes`}>
      <figcaption><Trans>Where each item sits now, and where this step puts it</Trans></figcaption>
      <ul>
        {view.rows.map((row, index) => (
          <li key={`${row.title}:${index}`}>
            <strong><UserText value={row.title} /></strong>
            {' — '}
            {t({ message: `${{ change: row.change }}: from ${{ from: row.from }} to ${{ to: row.to }}`, comment: 'A restructure row after the item title. change is a translated word such as Moved; from and to are places that already name their isolated titles.' })}
          </li>
        ))}
      </ul>
      {view.lines.length > 0 ? (
        <ul>
          {view.lines.map((line, index) => (
            <li key={`${index}:${line}`}>{line}</li>
          ))}
        </ul>
      ) : null}
    </figure>
  );
}
