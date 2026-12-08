/**
 * The prompt behind an agent step (agent-harness §2): the assembled context, its pins and its accounting,
 * shared by the plan card, the Settings preview and the resource-attachment rows. It lives outside the
 * plan card so the Settings chunk can render it without pulling the agent chunk in.
 */
/* lingui-set comment="Plan card cautions. Interpolated values: sources are untrusted source names, step is a step number, title and path name a quoted document, hits are flagged excerpts, name is a hook name." */
import type { ReactNode } from 'react';
import { t } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { Trans } from '@lingui/react/macro';
import { isolate } from '@caotang/i18n';
import { REQUEST_PIN_REASON, type PromptPreview as ContextPreview, type ContextRef } from '@caotang/harness';

import { UserText } from '../i18n/UserText.js';

import { contextKey, droppedContextPins } from '../app/context-choices.js';
import { costLineOf } from '../app/plan-preview.js';
import { contextDropText, contextLayerLabel } from './context-labels.js';
import { formatCount } from './shared.js';

export function PromptPreview({ context, summary, children, pinned = [], collapseAccounting = false, onExclude, onRestore }: {
  context: ContextPreview;
  summary?: ReactNode;
  children?: ReactNode;
  pinned?: readonly ContextRef[];
  collapseAccounting?: boolean;
  onExclude?: (ref: ContextRef) => void;
  onRestore?: (ref: ContextRef) => void;
}): ReactNode {
  useLingui();
  const promptTokens = formatCount(context.promptTokens);
  const completionTokens = formatCount(context.completionTokens);
  const focusSummary = context.focus?.summary ?? '';
  // Shown only when the profile has a price (provider-gateway §6); an unpriced profile shows the tokens and nothing else.
  const cost = costLineOf(context.cost);
  const pinnedKeys = new Set(pinned.map(contextKey));
  const items = [...new Map(context.layers.flatMap((layer) => (layer.kept ?? []).filter((item) => item.ref !== undefined &&
    (layer.id === 'L2' || layer.id === 'L3' || layer.id === 'L4' || (layer.id === 'L5' && (pinnedKeys.has(contextKey(item.ref)) || item.reason === REQUEST_PIN_REASON))))
    .map((item) => [contextKey(item.ref!), item] as const))).values()];
  // Attachments are L7's external resources and L5's verbatim passages and record excerpts — the entries whose exact
  // text the writer attached, carried on the kept item so the preview shows the bytes the model reads
  // (sources-and-evidence.md §4.1).
  const attachments = context.layers.flatMap((layer) =>
    layer.id === 'L7' ? layer.kept ?? [] : layer.id === 'L5' ? (layer.kept ?? []).filter((item) => item.text !== undefined) : []);
  const excluded = [...new Map(context.layers.flatMap((layer) => layer.drops.filter((drop) => drop.reason?.kind === 'writer-excluded' && drop.ref !== undefined)
    .map((drop) => [contextKey(drop.ref!), drop] as const))).values()];
  const accounting = <>
      {cost !== undefined ? <p className="context-cost">{cost}</p> : null}
      {children}
      <ul className="context-layers" aria-label={t`Layers`}>
        {context.layers.map((layer, index) => {
          const budget = layer.budget ?? 0;
          const share = budget > 0 ? Math.min(100, Math.round((layer.tokens / budget) * 100)) : 0;
          // A synopsis batch carries one focus layer per document, so the id alone is not unique.
          return (
            <li key={`${layer.id}:${index}`}>
              <span className="context-layer-name">
                {layer.id} {contextLayerLabel(layer.id, layer.name)}{summary === undefined ? '' : ':'}
              </span>
              <span className="context-bar" aria-hidden="true">
                <span style={{ width: `${share}%` }} />
              </span>
              <span className="context-layer-count">
                {budget > 0
                  ? t({ message: `${{ tokens: formatCount(layer.tokens) }} of ${{ budget: formatCount(budget) }} tokens`, comment: 'A prompt layer: its tokens against its budget.' })
                  : t({ message: `${{ tokens: formatCount(layer.tokens) }} tokens`, comment: 'A prompt layer with no budget: its token count.' })}
              </span>
            </li>
          );
        })}
      </ul>
      {context.focus !== undefined ? (
        <p className="context-focus">
          <Trans><strong>Focus</strong>: {focusSummary}</Trans>
        </p>
      ) : null}
  </>;
  const droppedPins = droppedContextPins(context.layers, pinned);
  const pinWarnings = new Set(droppedPins);
  return (
    <details className="context-preview">
      <summary>
        {summary ?? <Trans>Prompt for this step: about {promptTokens} tokens in, {completionTokens} out</Trans>}
      </summary>
      {attachments.length === 0 ? null : <ul className="context-reasons context-attachments" aria-label={t`Attachments`}>
        {attachments.map((item) => <li key={`${item.label}:${item.tokens}`}>
          <strong><UserText value={item.label} /></strong>: {item.reason} · {t`${{ tokens: formatCount(item.tokens) }} tokens`}
          {item.text === undefined ? null : <blockquote className="context-attachment-text"><UserText value={item.text} /></blockquote>}
        </li>)}
      </ul>}
      {items.length > 0 ? <ul className="context-reasons" aria-label={t`Included context`}>
        {items.map((item) => <li key={contextKey(item.ref!)}>
          <strong><UserText value={item.label} /></strong>: {item.reason === REQUEST_PIN_REASON ? t`Pinned for this request` : item.reason}
          {onExclude === undefined ? null : <button type="button" className="button is-quiet" onClick={() => onExclude(item.ref!)}
            aria-label={t`Leave out ${{ name: isolate(item.label) }} from optional context for this request (${{ id: item.ref!.id }})`}><Trans>Leave out optional context</Trans></button>}
        </li>)}
      </ul> : context.codex.included.length > 0 ? (
        <ul className="context-reasons" aria-label={t`Codex included`}>
          {context.codex.included.map((entry, index) => (
            <li key={`${entry.name}:${index}`}>
              <strong>{entry.name}</strong>: {entry.reason}
            </li>
          ))}
        </ul>
      ) : null}
      {excluded.length === 0 ? null : <ul className="context-reasons" aria-label={t`Excluded context`}>
        {excluded.map((item) => <li key={contextKey(item.ref!)}>
          <UserText value={item.label} />: <Trans>Left out of optional context for this request.</Trans>
          {onRestore === undefined ? null : <button type="button" className="button is-quiet" onClick={() => onRestore(item.ref!)}
            aria-label={t`Clear leave-out for ${{ name: isolate(item.label) }} (${{ id: item.ref!.id }})`}><Trans>Clear leave-out</Trans></button>}
        </li>)}
      </ul>}
      {droppedPins.length === 0 ? null : <ul className="context-dropped" aria-label={t`Pinned context not sent`}>
        {droppedPins.map((drop) => <li key={contextKey(drop.ref!)}><strong><Trans>Pinned context not sent</Trans></strong>: <UserText value={drop.label} />: {contextDropText(drop)}</li>)}
      </ul>}
      {onExclude === undefined ? null : <p className="muted context-hint"><Trans>Leave-outs affect optional context only. Required tool input, conversation history and read permissions do not change.</Trans></p>}
      {leftOut(context, pinWarnings).length > 0 ? (
        <ul className="context-dropped" aria-label={t`Left out`}>
          {leftOut(context, pinWarnings).map((reason, index) => (
            <li key={`${index}:${reason}`}>{reason}</li>
          ))}
        </ul>
      ) : null}
      {collapseAccounting ? <details className="context-accounting"><summary><Trans>Token breakdown</Trans></summary>{accounting}</details> : accounting}
    </details>
  );
}

/** What the assembly left out, in words: codex entries with their reason, then each layer's own cut notes. */
function leftOut(context: ContextPreview, pinWarnings: ReadonlySet<ContextPreview['layers'][number]['drops'][number]>): string[] {
  return [
    ...context.layers.flatMap((layer) => layer.drops.filter((drop) => !pinWarnings.has(drop))
      .map((drop) => [drop.label, contextDropText(drop)].join(': '))),
    ...(context.layers.some((layer) => layer.id === 'L2' && layer.drops.length > 0) ? [] : context.codex.dropped.map((entry) => [entry.name, entry.reason].join(': '))),
    ...context.layers.flatMap((layer) => layer.notes.map((note) => [contextLayerLabel(layer.id, layer.name), note].join(': '))),
  ];
}
