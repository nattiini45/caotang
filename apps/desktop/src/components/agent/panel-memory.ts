/**
 * What outlives one agent panel instance, by agent: switching Classic and Modern remounts the panel
 * (drawer or window), and the new one must neither replay a start intent or palette draft the old
 * one took nor lose the unsent Intent text. The panel keeps its unsent Intent, context overrides,
 * resource and passage chips, and the serials it has seen here. Composed by
 * `components/AgentPanel.tsx`.
 */

import type { ContextOverrides, ContextResourceAttachment, ManuscriptPassageAttachment, RecordExcerptAttachment, SourcePassageAttachment } from '@caotang/harness';
import type { ExternalResourceDescriptor } from '@caotang/mcp-client';
import type { AgentController } from '../../app/agent.js';

/**
 * What outlives one panel instance, by agent: switching Classic and Modern remounts the panel (drawer or window), and the new one must
 * neither replay a start intent or palette draft the old one took nor lose the unsent Intent text.
 */
export type ResourceChip =
  | { readonly status: 'reading'; readonly key: string; readonly choice: ExternalResourceDescriptor }
  | { readonly status: 'ready'; readonly key: string; readonly choice: ExternalResourceDescriptor; readonly attachment: ContextResourceAttachment }
  | { readonly status: 'failed'; readonly key: string; readonly choice: ExternalResourceDescriptor; readonly error: string };

export interface PassageChip {
  readonly key: string;
  readonly attachment: SourcePassageAttachment | ManuscriptPassageAttachment | RecordExcerptAttachment;
}

export interface PanelMemory {
  contextOverrides: ContextOverrides;
  intent: string;
  started: number;
  drafted: number;
  passaged: number;
  continued: number;
  resources: readonly ResourceChip[];
  passages: readonly PassageChip[];
}

const panelMemory = new WeakMap<AgentController, PanelMemory>();

/** The memory record for one agent, created empty on first use. */
export function memoryFor(agent: AgentController): PanelMemory {
  let memory = panelMemory.get(agent);
  if (memory === undefined) panelMemory.set(agent, (memory = { intent: '', contextOverrides: {}, started: 0, drafted: 0, passaged: 0, continued: 0, resources: [], passages: [] }));
  return memory;
}
