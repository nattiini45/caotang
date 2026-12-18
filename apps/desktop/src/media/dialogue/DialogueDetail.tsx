/**
 * The dialogue container's selected node detail and its finding badge (dialogue-narrative.md §3): a knot, stitch or the
 * top of the body as parsed — its lines, choices, diverts and findings. The badge labels a loose end, a dead end or an
 * unknown speaker; NodeDetail is shown under the outline and the badge also on the graph's cards.
 */

import { accessibleText } from '../../i18n/accessible-text.js';
import { isolate } from '@caotang/i18n';
import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import type { ReactNode } from 'react';

import type { DialogueFinding } from '../engines.js';
import type { OutlineNode } from '../dialogue-model.js';
import { InspectorSection } from '../MediaChrome.js';

/* lingui-set comment="The dialogue view. Interpolated values: title, name, condition, targets and expected are the writer's own Ink text or names; line is a line number; counts are numbers." */
/** The node's own content, read from the parse: its lines, its choices and its diverts. */
export function NodeDetail({ item }: { readonly item: OutlineNode }): ReactNode {
  useLingui();
  const line = item.line;
  const where = item.kind === 'root' ? t`The first lines of the container.` : t`Line ${line}`;
  return (
    <InspectorSection extraClass="dlg-detail" label={accessibleText(t`Node ${{ name: isolate(item.name) }}`)}>
      <p className="eyebrow">{item.kind === 'stitch' ? t`Stitch` : item.kind === 'knot' ? t`Knot` : t`Top of the body`}</p>
      <h3 className="inspector-title">{item.name}</h3>
      <p className="inspector-meta">
        {item.reached ? where : t`${where} · no divert or choice reaches it`}
      </p>
      {item.lines.length === 0 ? (
        <p className="muted"><Trans>No spoken line in this node.</Trans></p>
      ) : (
        <ol className="dlg-lines">
          {item.lines.map((line) => (
            <li key={line.line} className={line.kind === 'choice' ? 'is-choice' : undefined}>
              {line.speaker === null ? null : <span className="chip chip-label">{line.speaker}</span>} {line.text}
              {line.lineId === null ? null : <code className="dlg-line-id">{line.lineId}</code>}
            </li>
          ))}
        </ol>
      )}
      {item.choices.length === 0 ? null : (
        <ul className="dlg-choices" aria-label={t`Choices`}>
          {item.choices.map((choice) => (
            <li key={`${choice.line}:${choice.label}`}>
              “{choice.label}” → {choice.target}
              {choice.condition === null ? '' : ` ${t`when ${{ condition: choice.condition }}`}`}
              {choice.onceOnly ? ` ${t`(once)`}` : ''}
            </li>
          ))}
        </ul>
      )}
      {item.diverts.length === 0 ? null : <p className="muted">{t`Diverts to ${{ targets: item.diverts.join(', ') }}.`}</p>}
      {item.findings.map((finding, index) => (
        <p key={index} className="field-note">
          {finding.message}
          {finding.expected === undefined ? '' : ` ${t`Expected: ${{ expected: finding.expected }}.`}`}
        </p>
      ))}
    </InspectorSection>
  );
}

export function FindingBadge({ finding }: { readonly finding: DialogueFinding }): ReactNode {
  useLingui();
  const label = finding.checkId === 'branch.loose-end' ? t`Loose end` : finding.checkId === 'branch.dead-end' ? t`Unreached` : t`Unknown speaker`;
  return <span className={`badge ${finding.severity === 'warning' ? 'is-warn' : ''} dlg-badge`}>{label}</span>;
}
