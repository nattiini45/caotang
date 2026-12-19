/** The Scrivener reader's result: the binder as nodes, the project's vocabularies and settings, and what was not kept. */

import type { ImportAsset } from '@caotang/import-core';

export interface ScrivenerLoss {
  readonly code: 'truncated' | 'media' | 'compile-metadata' | 'formatting' | 'missing-document' | 'unreadable-document' | 'comments' | 'snapshot' | 'snapshot-index' | 'version';
  readonly subject?: 'synopsis' | 'notes' | 'body' | 'media';
  readonly title?: string;
  readonly count?: number;
  readonly value?: string;
  readonly snapshotKey?: string;
  readonly snapshotOrdinal?: number;
  readonly snapshotCount?: number;
  readonly snapshotDocumentId?: string;
}

export interface ScrivenerCustomValue {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly value: string;
}

export interface ScrivenerReference {
  readonly title: string;
  readonly binderId?: string;
  readonly destination?: string;
}

export interface ScrivenerCollection {
  readonly id: string;
  readonly title: string;
  readonly type: string;
  readonly members: readonly string[];
}

export interface ScrivenerTargets {
  readonly draftWords?: number;
  readonly deadline?: string;
  readonly sessionWords?: number;
}

export interface ScrivenerSnapshot {
  readonly title: string;
  readonly date: string;
  readonly body: string;
  readonly words: number;
  readonly scanKey: string;
  readonly notes?: string;
}

export interface ScrivenerNode {
  readonly id: string;
  readonly type: 'folder' | 'text' | 'media';
  readonly title: string;
  readonly synopsis?: string;
  readonly notes?: string;
  readonly body?: string;
  readonly words: number;
  readonly label?: string;
  readonly status?: string;
  readonly keywords: readonly string[];
  readonly customMetadata: readonly ScrivenerCustomValue[];
  readonly references: readonly ScrivenerReference[];
  readonly collections: readonly string[];
  readonly bookmarked: boolean;
  readonly icon?: string;
  /** The kind of the default child template Scrivener names for this folder, when that template is a sketch sheet. */
  readonly templateKind?: 'character' | 'place' | 'item';
  readonly includeInCompile: boolean;
  readonly snapshots: readonly ScrivenerSnapshot[];
  readonly mediaExtension?: string;
  readonly children: readonly ScrivenerNode[];
}

export interface ScrivenerVocabularyEntry {
  readonly id: string;
  readonly name: string;
  readonly color?: string;
}

export interface ScrivenerImport {
  readonly version: string;
  readonly creator?: string;
  readonly title: string;
  readonly manuscript: readonly ScrivenerNode[];
  readonly research: readonly ScrivenerNode[];
  readonly labels: readonly ScrivenerVocabularyEntry[];
  readonly statuses: readonly ScrivenerVocabularyEntry[];
  readonly templateSheets: number;
  readonly trash: number;
  readonly trashNodes: readonly ScrivenerNode[];
  readonly collections: readonly ScrivenerCollection[];
  readonly savedSearches: number;
  readonly targets?: ScrivenerTargets;
  /** Documents with their own Scrivener target. Per-document targets are reported and skipped in this version. */
  readonly documentTargets: number;
  readonly writingHistory: boolean;
  /** Scrivener `<$…>` placeholders kept as text in imported documents. */
  readonly placeholders: number;
  readonly assets: readonly ImportAsset[];
  readonly assetData: ReadonlyMap<string, Uint8Array>;
  readonly losses: readonly ScrivenerLoss[];
  readonly scanExtra: readonly { readonly where: string; readonly text: string; readonly snapshotKey?: string }[];
}

export type ScrivenerError =
  | { readonly kind: 'not-scrivener' }
  | { readonly kind: 'ambiguous-project'; readonly paths: readonly string[] }
  | { readonly kind: 'unsupported-version'; readonly version: string; readonly creator?: string }
  | { readonly kind: 'bad-xml'; readonly message: string }
  | { readonly kind: 'archive'; readonly message: string }
  | { readonly kind: 'empty' };

export type ScrivenerResult = { readonly ok: true; readonly value: ScrivenerImport } | { readonly ok: false; readonly error: ScrivenerError };
