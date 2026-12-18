/**
 * The findings inbox's view model (coherence.md §6.3, §5.2): one finding as a card shows it, the binder order the primary
 * passage uses, the severity sections grouped by fact, and the focus target after a dismissal. Pure functions over the
 * coherence file and the project; the label tables live in labels.ts and findings-model.ts re-exports this module's public names.
 */
import { t } from '@lingui/core/macro';
import { findingTypeLabel, type CoherenceFile, type Finding, type FindingSeverity, type FindingStatus } from '@caotang/coherence';
import type { MessageRef } from '@caotang/i18n';
import { getBody, type ProjectState } from '@caotang/store';
import { renderRef, titleValues } from '../../i18n/render-ref.js';
import { childrenOf, nodeById } from '../binder-model.js';
import { SEVERITY_SECTIONS, TYPE_LABELS, labelIn, type FindingFilter } from './labels.js';

/* lingui-set comment="Counts are display values; title and model identify writer content and the selected model. Check labels form a standalone list after a colon." */

/** One quoted passage of a finding, with the document it is in and the body-projection offsets the editor reveals. */
export interface QuoteView {
  readonly docId: string;
  readonly docTitle: string;
  readonly quote: string;
  readonly from: number;
  readonly to: number;
}

/**
 * The sentence a finding card shows (i18n.md §3.4, I7): a deterministic finding's reference in the
 * current interface language with its writer titles isolated once; a model-authored finding has no
 * reference, so the English it was stored with stays as written across a later locale switch.
 */
export function findingMessageText(finding: { readonly message: string; readonly messageRef?: MessageRef }): string {
  return finding.messageRef === undefined
    ? finding.message
    : renderRef(finding.messageRef, { userValues: titleValues(finding.messageRef) });
}

/** One finding as the card shows it. */
export interface FindingView {
  readonly id: string;
  readonly type: string;
  /** The type in the writer's words, which the card header shows (`findingTypeLabel`). */
  readonly typeLabel: string;
  readonly severity: FindingSeverity;
  readonly status: FindingStatus;
  readonly message: string;
  /** I7: the deterministic check's reference, when the finding has one. A model-authored finding has none. */
  readonly messageRef?: MessageRef;
  readonly expected: string | undefined;
  readonly note: string | undefined;
  readonly dismissedReason: string | undefined;
  readonly quotes: readonly QuoteView[];
  readonly redetected: number;
  /** The fact the finding is about (coherence.md §4.2). Findings that share it are one group card. */
  readonly factGroup: string;
  /** The check that produced it, for the card's label and the report. */
  readonly checkId: string;
  /**
   * Whether "Fix with agent" can plan a fix for it: its primary passage (binder order, `primaryQuoteOf`) is in a scene the agent drafts. A dialogue passage is not
   * one (the draft writes beats, not a rewrite of a passage), so such a finding offers no Fix.
   */
  readonly fixable: boolean;
}

/**
 * The binder position of every node, manuscript first: the order the writer reads the binder in (codex-panels §1). Every node
 * is ranked, not only documents, so a dialogue container's quote ranks by where it sits in the binder like any scene's.
 */
export function binderOrderOf(state: ProjectState): ReadonlyMap<string, number> {
  const order = new Map<string, number>();
  const visit = (parentId: string): void => {
    for (const node of childrenOf(state, parentId)) {
      order.set(node.id, order.size);
      visit(node.id);
    }
  };
  visit('root');
  return order;
}

/**
 * The primary passage of a finding: the quote Fix with agent rewrites (coherence.md §6.3). It is the quote whose document comes first
 * in the binder, then the quote earlier in that document. Binder order is one the writer sees, so the choice does not depend on the
 * document ids, which are minted per project. A dialogue container ranks by its own binder position too, so a finding whose first
 * quote is in one offers no Fix. A quote in a node the binder no longer holds comes after every other quote.
 */
export function primaryQuoteOf<Quote extends { readonly docId: string; readonly from: number }>(
  order: ReadonlyMap<string, number>,
  quotes: readonly Quote[],
): Quote | undefined {
  const rank = (quote: Quote): number => order.get(quote.docId) ?? Number.MAX_SAFE_INTEGER;
  let best: Quote | undefined;
  for (const quote of quotes) {
    if (best === undefined || rank(quote) < rank(best) || (rank(quote) === rank(best) && quote.from < best.from)) best = quote;
  }
  return best;
}

/** Whether a node is a scene the agent drafts (`scene.draft`'s own target): a document, in prose or in Fountain. */
export function isDraftableScene(state: ProjectState, docId: string): boolean {
  return nodeById(state, docId)?.type === 'document';
}

/**
 * The findings that share one fact (coherence.md §4.2, §8): one problem with citations, not one alarm per citation. The card's
 * heading is the first finding's message, and each finding keeps its own actions.
 */
export interface FindingGroupView {
  readonly factGroup: string;
  readonly severity: FindingSeverity;
  readonly heading: string;
  /** I7: the heading's reference when the first finding has one, so the group card can render it in the UI language. */
  readonly headingRef?: MessageRef;
  readonly findings: readonly FindingView[];
}

export interface SeveritySection {
  readonly severity: FindingSeverity;
  readonly label: string;
  readonly findings: readonly FindingView[];
  /** The same findings, grouped by fact in the order the file holds them. */
  readonly groups: readonly FindingGroupView[];
}

/** The title of a document, or a plain fallback when the document is gone (a dangling quote is shown, never hidden). */
export function docTitleOf(state: ProjectState, docId: string): string {
  return nodeById(state, docId)?.title ?? t`a document that is no longer in the project`;
}

/**
 * Whether a quoted passage is still the text the scan found: the document's body holds the quote at its offsets. The offsets
 * are only as good as the text they were taken from, so a passage the writer has edited since the scan is not revealed, since
 * revealing it would select other text (coherence.md §8). The scan is the way to find it again.
 */
export function quoteIsCurrent(state: ProjectState, quote: Pick<QuoteView, 'docId' | 'quote' | 'from' | 'to'>): boolean {
  return getBody(state, quote.docId).slice(quote.from, quote.to) === quote.quote;
}

/** Open findings, which is the number the tab's badge shows. */
export function openFindingCount(file: CoherenceFile | undefined): number {
  return file === undefined ? 0 : file.findings.filter((finding) => finding.status === 'open').length;
}

/**
 * The open findings that quote a scene, in the Findings tab's order (severity, then the file's): what Modern's Scene info lists with
 * **Show in Findings** (modern-interface.md §7.2). Nothing for no scene, and nothing without an open finding, before any view is built.
 */
export function openFindingsOfScene(state: ProjectState, file: CoherenceFile | undefined, docId: string | null): FindingView[] {
  if (docId === null || openFindingCount(file) === 0) return [];
  return severitySections(state, file, 'open').flatMap((section) => section.findings.filter((finding) => finding.quotes.some((quote) => quote.docId === docId)));
}

/** The findings the filter keeps, grouped by severity in the order the sections give. Empty sections are dropped. */
export function severitySections(state: ProjectState, file: CoherenceFile | undefined, filter: FindingFilter): SeveritySection[] {
  const findings = file === undefined ? [] : file.findings.filter((finding) => filter === 'all' || finding.status === filter);
  const order = binderOrderOf(state);
  const views = findings.map((finding) => viewOf(state, order, finding));
  return SEVERITY_SECTIONS.map((section) => {
    const own = views.filter((view) => view.severity === section.severity);
    return { severity: section.severity, label: section.label, findings: own, groups: groupsByFact(own, section.severity) };
  }).filter((section) => section.findings.length > 0);
}

/**
 * Groups one severity's findings by their fact. The group keeps the order of its first finding, so the inbox reads the file's
 * order rather than an order of its own. A finding with no message of its own takes its type as the heading, so no card is blank.
 */
export function groupsByFact(findings: readonly FindingView[], severity: FindingSeverity): FindingGroupView[] {
  const groups = new Map<string, FindingView[]>();
  for (const finding of findings) {
    const own = groups.get(finding.factGroup) ?? [];
    own.push(finding);
    groups.set(finding.factGroup, own);
  }
  return [...groups.entries()].map(([factGroup, members]) => ({
    factGroup,
    severity,
    heading: members[0]?.message || members[0]?.typeLabel || t`Finding`,
    headingRef: members[0]?.messageRef,
    findings: members,
  }));
}

function viewOf(state: ProjectState, order: ReadonlyMap<string, number>, finding: Finding): FindingView {
  const primary = primaryQuoteOf(order, finding.evidence);
  return {
    id: finding.id,
    type: finding.type,
    typeLabel: labelIn(TYPE_LABELS, finding.type) ?? findingTypeLabel(finding.type),
    severity: finding.severity,
    status: finding.status,
    message: finding.message,
    messageRef: finding.messageRef,
    expected: finding.expected,
    note: finding.note,
    dismissedReason: finding.dismissedReason,
    quotes: finding.evidence.map((evidence) => ({
      docId: evidence.docId,
      docTitle: docTitleOf(state, evidence.docId),
      quote: evidence.quote,
      from: evidence.from,
      to: evidence.to,
    })),
    redetected: finding.redetections?.length ?? 0,
    factGroup: finding.factGroup,
    checkId: finding.checkId,
    fixable: primary !== undefined && isDraftableScene(state, primary.docId),
  };
}

/**
 * The open finding after `findingId` in the order the tab shows them (severity, then group, then the card's place in it), or the one
 * before it when it is the last. Undefined when no other finding is open. Focus goes there after a dismissal, so the keyboard stays
 * on the findings.
 */
export function nextOpenFindingId(sections: readonly SeveritySection[], findingId: string): string | undefined {
  const open = sections
    .flatMap((section) => section.groups.flatMap((group) => group.findings))
    .filter((finding) => finding.status === 'open')
    .map((finding) => finding.id);
  const at = open.indexOf(findingId);
  if (at < 0) return open[0];
  return open[at + 1] ?? open[at - 1];
}
