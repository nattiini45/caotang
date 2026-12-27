import { t } from '@lingui/core/macro';
import { Trans } from '@lingui/react/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Menu, MenuContent, MenuItem } from '@ui-sdk/react/menu';
import { sourceProjectionArtifactPath, validProjection, type Source, type SourceAnnotation } from '@caotang/sources';
import { readSourceFile } from '@caotang/store';

import type { ProjectSession } from '../app/session.js';
import { CitationEvidencePicker } from './CitationEvidencePicker.js';
import { annotationTarget, citationMarkAt, resolveManuscriptCitation, type ManuscriptCitationLookup, type ManuscriptPassageTarget } from './citation-lookup.js';
import type { EvidenceOccurrence } from './citation-evidence.js';
import { Modal, useModalDialog } from './modal.js';

// Shared by every editor's menu, so the latest choice wins when two document windows have one waiting.
let newestChoice = 0;

/** Why *Go to source* opened nothing. */
type Refusal = Exclude<ManuscriptCitationLookup['kind'], 'open' | 'pick' | 'none'>;

/**
 * The manuscript selection's menu (sources-and-evidence.md §4.1), lazy-loaded: the editor itself is first-load code, so the
 * menu arrives only when the writer first opens it. The plain host div owns the surface meanwhile, and this popup is the
 * whole of the ui-sdk menu — the trigger wiring is an event handler on that div, because the trigger element must never be
 * swapped out from under the mounted editor. Cut and Copy run through the editor like the keyboard shortcuts, so undo and
 * the clipboard behave the same; Paste stays on the keyboard.
 *
 * *Go to source* is the manuscript half of §5.6: it shows when the selection sits in a `[@key…]` mark, detected with
 * `findCitations` over the body's plain text — never new syntax. The activation is a lookup, not a check: the key resolves
 * to the shelf source, the locator's number to the 1-based page, and the page to its annotations — one opens the reader at
 * it at the passage's span, several open §5.3's one picker (choosing only opens; nothing is written), none opens the page
 * with its note. A key no source carries, a key two sources share, a source without a projection, a page past the end of
 * the source and a citation without a number open nothing and say why.
 */
export default function EditorPassageMenu({
  open,
  onOpenChange,
  anchor,
  onCut,
  onCopy,
  onDiscuss,
  body,
  selection,
  sources = [],
  annotations = [],
  onOpenPassage,
  session,
  editorHidden,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly anchor: { readonly getBoundingClientRect: () => DOMRect };
  readonly onCut: () => void;
  readonly onCopy: () => void;
  readonly onDiscuss: () => void;
  /** The scene's body and the selection's offsets in it, captured as the menu opens — the editor keeps typing meanwhile. */
  readonly body?: string;
  readonly selection?: { readonly from: number; readonly to: number };
  readonly sources?: readonly Source[];
  readonly annotations?: readonly SourceAnnotation[];
  /** The lookup's navigation: the shelf opens the source at the page, focusing the passage's span, with the nothing-highlighted note when the page is empty. */
  readonly onOpenPassage?: (target: ManuscriptPassageTarget) => void;
  /** Reads a source's stored projection when its record carries no page count. */
  readonly session: ProjectSession;
  /** The writer is on another view. The editor stays mounted behind it, and a lookup still waiting must not pull them back. */
  readonly editorHidden: boolean;
}): ReactNode {
  useLingui();
  const [picking, setPicking] = useState<{ readonly sourceId: string; readonly page: number; readonly quote: string; readonly annotations: readonly SourceAnnotation[]; readonly occurrences: readonly EvidenceOccurrence[] } | null>(null);
  const [refusal, setRefusal] = useState<Refusal | null>(null);

  // The scan reads the whole scene, and the menu stays mounted while the writer types, so it runs once per capture.
  const navigable = onOpenPassage !== undefined;
  const mark = useMemo(
    () => (body !== undefined && selection !== undefined && navigable ? citationMarkAt(body, selection) : undefined),
    [body, selection, navigable],
  );

  // A lookup can wait on a stored projection. Opening the menu again, another activation, hiding the editor or unmounting makes
  // it stale, and it then does nothing. A reopening on the same selection hands over the same capture, so the opening itself has to count.
  const lookup = useRef(0);
  useEffect(() => { if (open) lookup.current += 1; }, [open, body, selection]);
  useEffect(() => { if (editorHidden) lookup.current += 1; }, [editorHidden]);
  useEffect(() => () => { lookup.current += 1; }, []);

  const collapseWhitespace = (text: string): string => text.replaceAll(/\s+/g, ' ').trim();

  const readPageCount = async (source: Source): Promise<number | undefined> => {
    try {
      const bytes = await readSourceFile(session.runtimeStore(), session.projectId, sourceProjectionArtifactPath(source));
      if (bytes === undefined) return undefined;
      const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
      return validProjection(parsed) ? parsed.pages?.length : undefined;
    } catch {
      return undefined;
    }
  };

  const goToSource = async (): Promise<void> => {
    if (mark === undefined || onOpenPassage === undefined) return;
    lookup.current += 1;
    newestChoice += 1;
    const request = lookup.current;
    const choice = newestChoice;
    const outcome = await resolveManuscriptCitation(mark, sources, annotations, readPageCount);
    if (request !== lookup.current || choice !== newestChoice) return;
    if (outcome.kind === 'unknown-key' || outcome.kind === 'ambiguous-key' || outcome.kind === 'no-projection' || outcome.kind === 'no-pages' || outcome.kind === 'out-of-range' || outcome.kind === 'no-locator') {
      setRefusal(outcome.kind);
      return;
    }
    if (outcome.kind === 'open') {
      // The sole annotation's offsets reach the reader, so the passage is highlighted and focused on arrival, not just its page.
      const sole = annotations.find((entry) => entry.id === outcome.annotationId);
      const source = sources.find((entry) => entry.id === outcome.sourceId);
      onOpenPassage(sole === undefined ? { sourceId: outcome.sourceId, page: outcome.page } : annotationTarget(source, sole, outcome.page));
      return;
    }
    if (outcome.kind === 'pick') {
      setPicking({
        sourceId: outcome.sourceId,
        page: outcome.page,
        quote: outcome.annotations[0]?.anchor.exact ?? '',
        annotations: outcome.annotations,
        occurrences: outcome.annotations.map((entry) => ({
          page: outcome.page,
          from: entry.anchor.from,
          to: entry.anchor.to,
          line: collapseWhitespace(entry.anchor.exact),
          before: collapseWhitespace(entry.anchor.prefix) || undefined,
          after: collapseWhitespace(entry.anchor.suffix) || undefined,
        })),
      });
      return;
    }
    onOpenPassage({ sourceId: outcome.sourceId, page: outcome.page, emptyNote: true });
  };

  return (
    <>
      <Menu open={open} onOpenChange={onOpenChange} onAction={(value) => {
        if (value === 'cut') onCut();
        if (value === 'copy') onCopy();
        if (value === 'discuss') onDiscuss();
        if (value === 'go-to-source') void goToSource();
      }}>
        <MenuContent className="editor-passage-menu" aria-label={t`Selected passage`} anchor={anchor}>
          <MenuItem value="cut"><Trans>Cut</Trans></MenuItem>
          <MenuItem value="copy"><Trans>Copy</Trans></MenuItem>
          <MenuItem value="discuss"><Trans>Discuss selection</Trans></MenuItem>
          {mark === undefined ? null : <MenuItem value="go-to-source" data-testid="editor-go-to-source"><Trans>Go to source</Trans></MenuItem>}
        </MenuContent>
      </Menu>
      {picking === null ? null : (
        <CitationEvidencePicker
          sourceTitle={sources.find((entry) => entry.id === picking.sourceId)?.title ?? ''}
          quote={picking.quote}
          occurrences={picking.occurrences}
          variant="locate"
          onChoose={(occurrence) => {
            // Every row is an annotation on the looked-up page, so the choice only opens the reader at its span — the
            // manuscript's lookup writes nothing (§5.6: the resolution is a lookup, not a check).
            setPicking(null);
            const chosen = picking.annotations[picking.occurrences.indexOf(occurrence)];
            const source = sources.find((entry) => entry.id === picking.sourceId);
            if (chosen !== undefined) onOpenPassage?.(annotationTarget(source, chosen, picking.page));
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {refusal === null ? null : <CitationRefusal kind={refusal} onClose={() => setRefusal(null)} />}
    </>
  );
}

/** The lookup's refusal, its own component so the dialog opens as it mounts: `useModalDialog` reads the ref once, in its mount effect. */
function CitationRefusal({ kind, onClose }: { readonly kind: Refusal; readonly onClose: () => void }): ReactNode {
  useLingui();
  const dialog = useRef<HTMLDialogElement>(null);
  useModalDialog(dialog);
  return (
    <Modal ref={dialog} className="editor-citation-refusal" aria-label={t`Go to source`} data-testid="editor-citation-refusal" onCancel={onClose}>
      <header className="citation-evidence-head">
        <h3><Trans>Go to source</Trans></h3>
        <button type="button" className="button" onClick={onClose}><Trans>Close</Trans></button>
      </header>
      <p>
        {kind === 'unknown-key' ? (
          <Trans>No source on the shelf carries this citation's key. The key is the source's bibliography key, edited in the source's inspector.</Trans>
        ) : kind === 'ambiguous-key' ? (
          <Trans>More than one source on the shelf carries this citation's key. Give each source its own bibliography key in the source's inspector.</Trans>
        ) : kind === 'no-projection' ? (
          <Trans>This source has no extracted text to look the passage up in.</Trans>
        ) : kind === 'no-pages' ? (
          <Trans>This source is read in blocks, not pages, so a page number does not say where the passage is. Open the source on the Sources shelf and use Find in source.</Trans>
        ) : kind === 'out-of-range' ? (
          <Trans>This citation names a page this source does not have.</Trans>
        ) : (
          <Trans>This citation names no page to look up. A locator is the page as you would print it, like the 42 in [@key, S. 42].</Trans>
        )}
      </p>
    </Modal>
  );
}
