/**
 * The codex panel — codex.md §8 and codex-panels.md §1–§2, in the left rail's Codex tab.
 *
 * The list groups the entries by type and filters them by a search box and the type and policy
 * chips (codex-panels §2). An entry opens in its editor, where each change is one bus command:
 * `codex.upsert` for the fields (codex.md §7) and `codex.attach` for the attachments (codex.md §5).
 * The panel owns only what the spec says a view owns: the selection, the filter, and drafts a
 * field has not yet committed. Nothing here writes the project.
 *
 * The appearance view (codex-panels §1) lists the documents that mention the entry, in manuscript
 * order, with each count. It is read from the session's mention cache, so it runs no detection of
 * its own, and it follows the text as the text is saved.
 *
 * This file is the composition: which entry is shown, the list/graph switch, the focus request
 * and the onShow notice. The parts live beside it under codex/: the list in codex/codex-list.tsx,
 * the entry editor in codex/entry-editor.tsx, its plain fields in codex/fields.tsx, its link fields
 * in codex/linked-fields.tsx and the shared helpers in codex/helpers.ts. The lazy views
 * (CodexGraph, CodexDetails, CodexReferences, CodexRelations) stay lazy in those modules.
 */

import { useEffect, useState, type ReactNode } from 'react';
import type { ProjectSession } from '../app/session.js';
import { useSession } from './shared.js';
import { CodexList } from './codex/codex-list.js';
import { CodexEntryEditor } from './codex/entry-editor.js';

export interface CodexPanelProps {
  readonly session: ProjectSession;
  /**
   * Opens a document in the editor, as the binder does: the appearance view's click-through (codex-panels §1). With an offset,
   * the editor reveals the first hit of the entry in that document.
   */
  readonly onOpenDocument: (docId: string, offset?: number) => void;
  /** Sends a request to the agent through the usual path: the empty codex's seed card (codex.md §8). */
  readonly onAgentIntent: (intent: string) => void;
  /**
   * An entry the shell asked the panel to show: a mention chip in the inspector (codex.md §8). A new `serial` opens the entry
   * again even when it is already the one shown.
   */
  readonly focus?: { readonly entryId: string; readonly serial: number } | null;
  /** Told which entry the panel shows (`null`: the list), so the windowed desktop can open it in a window of its own (window-manager.md §5.10). */
  readonly onShow?: (entryId: string | null) => void;
}

export function CodexPanel({ session, onOpenDocument, onAgentIntent, focus = null, onShow }: CodexPanelProps): ReactNode {
  useSession(session);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The list/graph switch belongs to the panel, not the list, so opening an entry and coming back keeps it.
  const [view, setView] = useState<'list' | 'graph'>('list');
  // A new focus request opens its entry. The serial is the request, so the same entry asked for again opens again. The
  // comparison is made while rendering, so the panel never paints the entry it was not asked to show.
  const [answered, setAnswered] = useState<number | null>(null);
  if (focus !== null && focus.serial !== answered) {
    setAnswered(focus.serial);
    setSelectedId(focus.entryId);
  }
  const entries = session.mentions.entriesOf(session.state);
  const selected = selectedId === null ? undefined : entries.find((entry) => entry.id === selectedId);
  const shownId = selected?.id ?? null;
  useEffect(() => onShow?.(shownId), [onShow, shownId]);

  if (selected === undefined) {
    return <CodexList session={session} entries={entries} view={view} onView={setView} onOpen={setSelectedId} onAgentIntent={onAgentIntent} />;
  }
  return (
    <CodexEntryEditor
      key={selected.id}
      session={session}
      entry={selected}
      onBack={() => setSelectedId(null)}
      onOpenEntry={setSelectedId}
      onOpenDocument={onOpenDocument}
    />
  );
}
