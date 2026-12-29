/**
 * The agent panel's draft injections: the Intent box text (kept in the panel memory), the start
 * intent, the palette draft and the reader's passage attachment, each guarded by its serial so a
 * re-render never replays a gesture. Used by `components/AgentPanel.tsx`.
 */
/* lingui-set comment="Agent panel copy. Interpolated values: message and restored are restore outcome sentences, step is a step or tool name, name is a context label or tool name, id is a context ref id." */

import { useEffect, useRef, useState, type RefObject } from 'react';
import { t } from '@lingui/core/macro';
import { SOURCE_LIMITS } from '@caotang/sources';
import type { ContextOverrides, ManuscriptPassageAttachment, RecordExcerptAttachment, SourcePassageAttachment } from '@caotang/harness';
import type { ResearchRecord } from '@caotang/sources';
import { recordExcerpt, recordSourceIds } from '../../app/research-model.js';
import type { AgentController } from '../../app/agent.js';
import type { StartIntent } from '../../App.js';
import { chooseContext } from '../../app/context-choices.js';
import { formatCount } from '../../i18n/locale.js';
import { memoryFor, type PassageChip } from './panel-memory.js';

export function usePanelDrafts({ agent, startIntent, draft, passage, recordContinue, setIntent, intentRef, contextOverrides, updateContext, passages, setPassages }: {
  readonly agent: AgentController;
  readonly startIntent: StartIntent | null;
  readonly draft: { readonly text: string; readonly serial: number } | null;
  readonly passage: { readonly attachment: SourcePassageAttachment | ManuscriptPassageAttachment; readonly serial: number } | null;
  readonly recordContinue: { readonly record: ResearchRecord; readonly serial: number } | null;
  readonly setIntent: (next: string | ((current: string) => string)) => void;
  readonly intentRef: RefObject<HTMLInputElement | null>;
  readonly contextOverrides: ContextOverrides;
  readonly updateContext: (next: ContextOverrides) => void;
  readonly passages: readonly PassageChip[];
  readonly setPassages: (next: (current: readonly PassageChip[]) => readonly PassageChip[]) => void;
}) {
  // The instruction of a turn the writer rewound, offered when the Intent box already holds a draft: that draft is never replaced unasked.
  const [oldInstruction, setOldInstruction] = useState<string | null>(null);
  const handled = useRef(memoryFor(agent).started);

  // A demo run that the first-run card started: the shell submits its intent once, when the panel is there. Every start is a
  // demo intent, so it runs on the built-in demo profile.
  useEffect(() => {
    if (startIntent === null || startIntent.serial === handled.current) return;
    handled.current = memoryFor(agent).started = startIntent.serial;
    void agent.submit(startIntent.intent, { demo: true });
  }, [agent, startIntent]);

  // Text from the palette: into the Intent box, after any draft already there, with the caret at its end. Nothing is sent.
  const drafted = useRef(memoryFor(agent).drafted);
  useEffect(() => {
    if (draft === null || draft.serial === drafted.current) return;
    drafted.current = memoryFor(agent).drafted = draft.serial;
    setIntent((current) => (current.trim() === '' ? draft.text : `${current.trimEnd()} ${draft.text}`));
    requestAnimationFrame(() => {
      const field = intentRef.current;
      if (field === null) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }, [agent, draft, intentRef, setIntent]);

  // A passage from the reader's Discuss selection: a visible chip, its source pinned, the Intent box seeded when it is
  // empty, focus to the box — and nothing sent (sources-and-evidence.md §4). The writer's own draft is never replaced:
  // the seed only fills an empty box, and the prepared sentence is plain editable text.
  const passaged = useRef(memoryFor(agent).passaged);
  const [passageRefusal, setPassageRefusal] = useState<string | null>(null);
  useEffect(() => {
    if (passage === null || passage.serial === passaged.current) return;
    passaged.current = memoryFor(agent).passaged = passage.serial;
    const { attachment } = passage;
    // The shelf's bounds are named in the refusal rather than silently crossed (sources-and-evidence.md §2.3): a turn
    // carries at most three passages, each at most 4,000 characters.
    const refusal = attachment.quote.length > SOURCE_LIMITS.quoteChars
      ? t`A passage is at most ${{ chars: formatCount(SOURCE_LIMITS.quoteChars) }} characters. Select a shorter passage.`
      : passages.length >= SOURCE_LIMITS.attachmentsPerTurn
        ? t`At most ${{ count: formatCount(SOURCE_LIMITS.attachmentsPerTurn) }} passages can be attached to one request. Remove one before attaching another.`
        : null;
    setPassageRefusal((current) => (current === refusal ? current : refusal));
    const source = attachment.kind === 'source-passage';
    const locator = source ? ('page' in attachment.address ? `p${attachment.address.page}` : attachment.address.block) : attachment.docId;
    const key = `${source ? attachment.sourceId : attachment.docId}:${locator}:${attachment.quote.length}:${attachment.quote.slice(0, 40)}`;
    setPassages((current) => refusal !== null || current.some((chip) => chip.key === key) ? current : [...current, { key, attachment }]);
    // A refused passage pins nothing and seeds nothing — the same overrides go back, a same-reference no-op — and the
    // bound's line above the box is the whole answer. Focus still moves to the box, so the writer reads the refusal
    // where the chip would have waited.
    updateContext(refusal === null ? chooseContext(contextOverrides, source ? { kind: 'source', id: attachment.sourceId } : { kind: 'doc', id: attachment.docId }, 'pin') : contextOverrides);
    setIntent((current) => (refusal !== null || current.trim() !== '' ? current : t`What does this passage say, and what supports it? Cite the original passages.`));
    requestAnimationFrame(() => {
      const field = intentRef.current;
      if (field === null) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
    // The serial guard is what keeps a re-run from replaying the gesture: the effect may re-run when the controls
    // change, and only a serial the panel has not seen acts.
  }, [agent, passage, intentRef, setIntent, setPassages, updateContext, contextOverrides, passages]);
  // *Continue from here* (sources-and-evidence.md §6.2): the record pinned as a record-excerpt attachment, its sources pinned, the
  // Intent box seeded with a follow-up, focus to the box — and nothing sent. The record's earlier answer travels as "what I
  // concluded last time", never as evidence: every quotation in the new answer must still come from a passage this turn read.
  const continued = useRef(memoryFor(agent).continued);
  useEffect(() => {
    if (recordContinue === null || recordContinue.serial === continued.current) return;
    continued.current = memoryFor(agent).continued = recordContinue.serial;
    const { record } = recordContinue;
    const attachment: RecordExcerptAttachment = { kind: 'record-excerpt', recordId: record.id, excerpt: recordExcerpt(record) };
    const key = `record:${record.id}`;
    setPassages((current) => (current.some((chip) => chip.key === key) ? current : [...current, { key, attachment }]));
    let next = contextOverrides;
    for (const sourceId of recordSourceIds(record).slice(0, SOURCE_LIMITS.pinnedSourcesPerTurn)) {
      next = chooseContext(next, { kind: 'source', id: sourceId }, 'pin');
    }
    updateContext(next);
    setIntent((current) => (current.trim() !== '' ? current : t`Continue from this record: what is still open, and what would settle it?`));
    requestAnimationFrame(() => {
      const field = intentRef.current;
      if (field === null) return;
      field.focus();
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }, [agent, recordContinue, intentRef, setIntent, setPassages, updateContext, contextOverrides]);
  return { oldInstruction, setOldInstruction, passageRefusal, setPassageRefusal };
}
