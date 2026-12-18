/**
 * The timeline edit a step proposes: every field it changes with its value before and after, and the
 * findings it would resolve and raise. The field, part and severity words are tables so a new value is
 * one entry. One of the plan card's step previews, chosen by `step-preview.tsx`.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */

import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { plural, t } from '@lingui/core/macro';
import type { ReactNode } from 'react';

import type { TimelineCard } from '@caotang/harness';

import { UserText } from '../../../../i18n/UserText.js';

/** The writer's word for a field a timeline row changes. The harness names them in a closed set; one it does not know is shown as it came. */
function timelineFieldWords(field: string): string {
  switch (field) {
    case 'day':
      return t`Day`;
    case 'duration':
      return t`Duration`;
    case 'mode':
      return t`Mode`;
    case 'POV':
      return t`Point of view`;
    case 'story part':
      return t`Story part`;
    case 'after':
      return t`Must follow`;
    case 'position':
      return t`Place in the binder`;
    default:
      return field;
  }
}

const TIMELINE_PART_WORDS: Readonly<Record<string, string>> = {
  get prologue() { return t`Prologue`; },
  get epilogue() { return t`Epilogue`; },
};

function timelinePartWords(part: string): string {
  return TIMELINE_PART_WORDS[part] ?? t`Main story`;
}

const SEVERITY_WORDS: Readonly<Record<string, string>> = {
  get error() { return t`Error`; },
  get warning() { return t`Warning`; },
};

function severityWords(severity: string): string {
  return SEVERITY_WORDS[severity] ?? t`Note`;
}

/** The findings a timeline batch would resolve or raise, as a heading, the listed ones and the count of those not listed. */
function TimelineFindings({ heading, empty, list, total }: { heading: string; empty: string; list: TimelineCard['findingsDelta']['added']; total: number }): ReactNode {
  const unlisted = total - list.length;
  return (
    <section aria-label={heading}>
      <h4 className="timeline-plan-heading">{heading}</h4>
      {total === 0 ? (
        <p>{empty}</p>
      ) : (
        <ul>
          {list.map((finding, index) => (
            <li key={`${finding.checkId}:${index}`}>
              <span className="badge is-warn">{severityWords(finding.severity)}</span> <UserText value={finding.message} />
            </li>
          ))}
        </ul>
      )}
      {unlisted > 0 ? <p className="field-note">{plural(unlisted, { one: '# more finding is not listed here.', other: '# more findings are not listed here.' })}</p> : null}
    </section>
  );
}

/** The timeline edit a step proposes: every field it changes with its value before and after, and the findings it would resolve and raise. */
export function TimelinePreviewBlock({ view }: { readonly view: TimelineCard }): ReactNode {
  useLingui();
  const omitted = view.omittedRows ?? 0;
  const total = view.rows.length + omitted;
  return (
    <figure className="plan-draft timeline-plan" aria-label={t`Timeline changes this step makes`}>
      <figcaption>{plural(total, { one: '# timeline change, shown before approval', other: '# timeline changes, shown before approval' })}</figcaption>
      {view.rows.length === 0 ? (
        <p><Trans>This step changes no scene’s day, duration, part or place.</Trans></p>
      ) : (
        <table className="timeline-plan-rows">
          <caption className="visually-hidden"><Trans>Each change, from its value now to its value after this step</Trans></caption>
          <thead>
            <tr>
              <th scope="col"><Trans>Scene or folder</Trans></th>
              <th scope="col"><Trans>Part</Trans></th>
              <th scope="col"><Trans>Field</Trans></th>
              <th scope="col"><Trans>Before</Trans></th>
              <th scope="col"><Trans>After</Trans></th>
            </tr>
          </thead>
          <tbody>
            {view.rows.map((row, index) => (
              <tr key={`${row.node}:${row.field}:${index}`} data-field={row.field}>
                <th scope="row"><UserText value={row.node} /></th>
                <td>{timelinePartWords(row.part)}</td>
                <td>{timelineFieldWords(row.field)}</td>
                <td><UserText value={row.before} /></td>
                <td><UserText value={row.after} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {omitted > 0 ? <p className="field-note">{plural(omitted, { one: '# more change is not listed here. It is applied with the rest.', other: '# more changes are not listed here. They are applied with the rest.' })}</p> : null}
      <TimelineFindings heading={t`Findings this would resolve`} empty={t`It would resolve no open finding.`} list={view.findingsDelta.resolved} total={view.findingsDelta.resolvedCount} />
      <TimelineFindings heading={t`Findings this would raise`} empty={t`It would raise no new finding.`} list={view.findingsDelta.added} total={view.findingsDelta.addedCount} />
    </figure>
  );
}
