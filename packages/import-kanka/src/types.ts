/**
 * The shapes and refusal of a Kanka export read (#293): the campaign, its entities, pages, keywords, history and
 * gallery indexes, assets and counts, and the named refusals. Shared by the reader and the modules it composes.
 */

import type { ImportAsset, LossWarning } from '@caotang/import-core';
import type { HtmlDropped } from '@caotang/import-html';

import type { KankaInfo } from './campaign.js';
import type { KankaEntity } from './entity.js';
import type { KankaPage, KankaLabels } from './pages.js';

export interface KankaImport {
  campaign: string;
  info: KankaInfo;
  /** Every entity the export carries, tags aside, in module then name order. */
  entities: KankaEntity[];
  /** One page per entity, in the same order. */
  pages: KankaPage[];
  /** The keywords each entity offers: the campaign's word for its module, its own type and its tags. Capped at the keywords field's 32, each trimmed to 64 characters; the rest are in `keywordOverflow`. */
  keywords: Map<number, string[]>;
  /** The keywords past the field's limit, named so the report can list them instead of dropping them silently. */
  keywordOverflow: string[];
  /** The world-history index: events and the calendar reminders that are not a birth or a death. `body` is the list; the caller writes the heading in the writer's language. */
  history: { title: string; body: string } | null;
  /** The gallery pictures no entity uses, as a list of pictures and names. */
  gallery: { title: string; body: string } | null;
  assets: ImportAsset[];
  assetData: Map<string, Uint8Array>;
  remoteImages: string[];
  dropped: HtmlDropped;
  losses: LossWarning[];
  refusedSvg: number;
  missingPictures: number;
  unresolvedMentions: number;
  privateEntities: number;
}

export type KankaError =
  | { kind: 'not-kanka' }
  | { kind: 'old-export'; version: string }
  | { kind: 'archive'; message: string }
  | { kind: 'empty' };

export type KankaResult = { ok: true; value: KankaImport } | { ok: false; error: KankaError };

/** The page's own headings, in the writer's language; the app passes them, as it passes the splitter's labels. */
export interface KankaReadOptions {
  labels?: KankaLabels;
}
