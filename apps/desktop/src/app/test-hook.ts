/**
 * `window.__caotang` — read-only views of the open session, for the Playwright suite.
 *
 * Installed only in development builds (`import.meta.env.DEV`), so a production bundle
 * carries neither the hook nor the code behind it. It exposes what the spec says the
 * tests should read: the activity log rows, which are the command trace (ui-modules §6),
 * and the project's tree and bodies, which are the final state the trace should produce.
 *
 * Nothing here writes. A test drives the app through its gestures and reads the result.
 */

import type { ProjectSession } from './session.js';

export interface TraceRow {
  readonly command: string;
  readonly issuedBy: 'user' | 'agent';
  readonly summary: string;
  readonly affected: readonly { readonly nodeId: string; readonly title: string }[];
  readonly undoGroupId: string | null;
}

/** A dispatch the bus turned away. It has no activity row, so this is how a test sees one. */
export interface RejectedRow {
  readonly command: string;
  readonly issuedBy: 'user' | 'agent';
  readonly code: string;
}

export interface TreeRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly type: string;
  readonly title: string;
  readonly order: number;
  readonly status: string | null;
  readonly label: string | null;
  readonly keywords: readonly string[];
  readonly synopsis: string;
  readonly notes: string;
  readonly excludeFromCompile: boolean;
  /** The node's kind (`show`, `av-script`, `screenplay`, …), or null for a plain folder or a prose document. */
  readonly kind: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  readonly style?: string;
  readonly shot?: Record<string, unknown>;
  readonly dialogue?: Record<string, unknown>;
  readonly comic?: Record<string, unknown>;
  readonly comicPage?: Record<string, unknown>;
  readonly showMeta?: Record<string, unknown>;
  readonly episodeMeta?: Record<string, unknown>;
  readonly publish?: Record<string, unknown>;
}

/** One citation behind a codex entry, as the manifest holds it (codex.md §2, K4). */
export interface CodexSourceRow {
  readonly docId: string;
  readonly quote: string;
  readonly from?: number;
  readonly to?: number;
  readonly extractedAt?: string;
}

/** A codex entry as the manifest holds it: every field a round trip could lose, not only the few the panels show. */
export interface CodexRow {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly type: string;
  readonly description: string;
  readonly includePolicy: string;
  readonly caseSensitive: boolean;
  readonly exclude: readonly string[];
  readonly attachments: readonly string[];
  readonly keywords: readonly string[];
  readonly visualRefs?: readonly string[];
  readonly citation?: {
    readonly bibliographyKey?: string;
    readonly type?: string;
    readonly authors?: readonly string[];
    readonly year?: number;
    readonly title?: string;
    readonly publisher?: string;
  };
  readonly details?: Readonly<Record<string, unknown>>;
  readonly references?: readonly unknown[];
  readonly relations?: readonly { readonly id?: string; readonly targetId?: string; readonly label?: string }[];
  readonly origin: string;
  readonly sources: readonly CodexSourceRow[];
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

/** The body-projection range an editor has selected, and the document it is in. */
export interface SelectionRow {
  readonly docId: string;
  readonly from: number;
  readonly to: number;
}

/** How one mounted editor reports its selection: its body offsets, or `null` when nothing is selected or it is not shown. */
export type SelectionReader = () => { readonly from: number; readonly to: number } | null;

const selectionReaders = new Map<string, SelectionReader>();

/**
 * An editor pane registers how to read its selection while it is mounted, under its document. The hook reads them; nothing
 * else does. The returned function removes the registration when the pane unmounts or changes its document.
 */
export function registerSelectionReader(docId: string, read: SelectionReader): () => void {
  selectionReaders.set(docId, read);
  return () => {
    if (selectionReaders.get(docId) === read) selectionReaders.delete(docId);
  };
}

export interface CaotangTestHook {
  /** The activity log, oldest first. View commands are included; they are marked by their name. */
  activity(): TraceRow[];
  /** The text the shown editor has selected, as body offsets in its document, or `null` when nothing is selected. */
  selection(): SelectionRow | null;
  /** The dispatches the bus turned away, oldest first. A refused dispatch is not in `activity()`. */
  rejected(): RejectedRow[];
  /** The open project's tree, in the order the manifest holds it. */
  tree(): TreeRow[];
  /** A document's body, or `null` when there is no such document. */
  body(docId: string): string | null;
  /** How many undo groups the session holds. */
  undoGroups(): number;
  /** The project id of the open session, or `null` on the projects screen. */
  projectId(): string | null;
  /** The picture registry as the manifest holds it: the records and the placements, in order. */
  pictures(): PicturesRow;
  /** Codex entries as the manifest holds them: every field a round trip could lose, not only the few the panels show. */
  codex(): readonly CodexRow[];
  /** Timeline declarations by document id, as the coherence file holds them. */
  sceneMeta(): Readonly<Record<string, unknown>>;
  /** The hall the manifest holds (halls.md §4.1), or `null` for a project that has none. */
  hall(): { readonly id: string; readonly version: number; readonly starter?: string } | null;
  /** The project's own words for codex types (halls.md §4.1). */
  codexTypeLabels(): Readonly<Record<string, string>>;
  /** The writer's hooks as the manifest holds them (hooks.md §5), with the hall origin a hall stamped on one. */
  hooks(): readonly { readonly id: string; readonly name: string; readonly origin?: string }[];
}

export interface PicturesRow {
  readonly records: readonly {
    readonly id: string;
    readonly file: string;
    readonly bytes: number;
    readonly width: number | null;
    readonly height: number | null;
    readonly caption: string | null;
    readonly alt: string | null;
    readonly tags: readonly string[];
    readonly decorative: boolean;
    readonly workingCopy: boolean;
  }[];
  readonly links: readonly { readonly id: string; readonly assetId: string; readonly role: string; readonly kind: string; readonly nodeId: string | null; readonly note: string | null }[];
}

declare global {
  interface Window {
    __caotang?: CaotangTestHook;
  }
}

export function installTestHook(current: () => ProjectSession | null): void {
  if (!import.meta.env.DEV) return;
  window.__caotang = {
    activity: () => {
      const session = current();
      if (!session) return [];
      return session.log.entries().map((entry) => ({
        command: entry.command,
        issuedBy: entry.issuedBy,
        summary: entry.summary,
        affected: entry.affected.map((node) => ({ nodeId: node.nodeId, title: node.title })),
        undoGroupId: entry.undoGroupId ?? null,
      }));
    },
    selection: () => {
      for (const [docId, read] of selectionReaders) {
        const range = read();
        if (range !== null) return { docId, from: range.from, to: range.to };
      }
      return null;
    },
    rejected: () => {
      const session = current();
      if (!session) return [];
      return session.rejected().map((row) => ({ command: row.command, issuedBy: row.issuedBy, code: row.code }));
    },
    tree: () => {
      const session = current();
      if (!session) return [];
      return session.state.manifest.tree.map((node) => ({
        id: node.id,
        parentId: node.parentId,
        type: node.type,
        title: node.title,
        order: node.order,
        status: node.status,
        label: node.label,
        keywords: [...node.keywords],
        synopsis: node.synopsis,
        notes: node.notes,
        excludeFromCompile: node.excludeFromCompile === true,
        kind: node.kind ?? null,
        createdAt: node.createdAt ?? null,
        updatedAt: node.updatedAt ?? null,
        ...(node.style === undefined ? {} : { style: node.style }),
        ...(node.shot === undefined ? {} : { shot: node.shot }),
        ...(node.dialogue === undefined ? {} : { dialogue: node.dialogue }),
        ...(node.comic === undefined ? {} : { comic: node.comic }),
        ...(node.comicPage === undefined ? {} : { comicPage: node.comicPage }),
        ...(node.showMeta === undefined ? {} : { showMeta: node.showMeta }),
        ...(node.episodeMeta === undefined ? {} : { episodeMeta: node.episodeMeta }),
        ...(node.publish === undefined ? {} : { publish: node.publish }),
      }));
    },
    body: (docId) => current()?.state.documents.get(docId)?.body ?? null,
    undoGroups: () => current()?.undo.groups().length ?? 0,
    projectId: () => current()?.projectId ?? null,
    codex: () =>
      (current()?.state.manifest.codex ?? []).map((entry) => ({
        id: entry.id,
        name: entry.name,
        aliases: [...entry.aliases],
        type: entry.type,
        description: entry.description,
        includePolicy: entry.includePolicy,
        caseSensitive: entry.caseSensitive,
        exclude: [...entry.exclude],
        attachments: [...entry.attachments],
        keywords: [...entry.keywords],
        ...(entry.visualRefs === undefined ? {} : { visualRefs: [...entry.visualRefs] }),
        ...(entry.citation === undefined ? {} : { citation: entry.citation }),
        ...(entry.details === undefined ? {} : { details: entry.details }),
        ...(entry.references === undefined ? {} : { references: entry.references }),
        ...(entry.relations === undefined
          ? {}
          : {
              relations: (entry.relations as readonly { id?: string; targetId?: string; label?: string }[]).map((relation) => ({
                ...relation,
              })),
            }),
        origin: entry.origin,
        sources: entry.sources.map((source) => ({ ...source })),
        ...(entry.createdAt === undefined ? {} : { createdAt: entry.createdAt }),
        ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }),
      })),
    sceneMeta: () => ({ ...(current()?.state.coherence?.sceneMeta ?? {}) }),
    hall: () => {
      const hall = current()?.state.manifest.hall;
      return hall === undefined ? null : { id: hall.id, version: hall.version, ...(hall.starter === undefined ? {} : { starter: hall.starter }) };
    },
    codexTypeLabels: () => ({ ...(current()?.state.manifest.codexTypeLabels ?? {}) }),
    hooks: () => (current()?.state.manifest.agent?.hooks ?? []).map((hook) => ({ id: hook.id, name: hook.name, ...(hook.origin === undefined ? {} : { origin: hook.origin }) })),
    pictures: () => {
      const manifest = current()?.state.manifest;
      return {
        records: (manifest?.assets ?? []).map((record) => ({
          id: record.id,
          file: record.file,
          bytes: record.bytes,
          width: record.width ?? null,
          height: record.height ?? null,
          caption: record.caption ?? null,
          alt: record.alt ?? null,
          tags: record.tags ?? [],
          decorative: record.decorative === true,
          workingCopy: record.workingCopy !== undefined,
        })),
        links: (manifest?.assetLinks ?? []).map((link) => ({
          id: link.id,
          assetId: link.assetId,
          role: String(link.role),
          kind: link.target.kind,
          nodeId: typeof (link.target as { nodeId?: unknown }).nodeId === 'string' ? (link.target as { nodeId: string }).nodeId : null,
          note: link.note ?? null,
        })),
      };
    },
  };
}
