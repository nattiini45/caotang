/**
 * [editor-engine.md] §4 — the body projection of the live document, derived on demand and cached per document state.
 *
 * Serialization runs on a `caotangSchema` copy: `remark-prosemirror` compares node types by identity against the node's own schema,
 * and the live schema is another instance. A flush needs only the body, so `body()` serializes and stops; the offset map is built
 * only by the members that take or return offsets. While review marks are on screen the copy is the accepted text (§15), and live
 * positions are mapped to it.
 */
import type { Editor } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import type { Mapping } from '@tiptap/pm/transform';
import { serialize } from '../../pipeline.js';
import { caotangSchema } from '../../schema.js';
import { buildProjectionMap } from '../../seam.js';
import type { ProjectionMap } from '../../seam.js';
import type { SuggestionLayer } from '../suggestions.js';

export interface SnapshotCache {
  body(): string;
  projection(): ProjectionMap;
  /** A live position as the position the body projection reads, and back. */
  toProjected(pos: number, assoc?: -1 | 1): number;
  toLive(pos: number, assoc?: -1 | 1): number;
}

interface Snapshot {
  readonly doc: PmNode;
  readonly copy: PmNode;
  /** Live positions to the positions of `copy`, or `null` while the document holds no review marks. */
  readonly mapping: Mapping | null;
  text: string | null;
  map: ProjectionMap | null;
}

export const createSnapshotCache = (editor: Editor, layer: SuggestionLayer | null): SnapshotCache => {
  let snapshot: Snapshot | null = null;
  const current = (): Snapshot => {
    const live = editor.state.doc;
    if (snapshot === null || snapshot.doc !== live) {
      const projected = layer?.project(live) ?? null;
      snapshot = {
        doc: live,
        copy: caotangSchema.nodeFromJSON((projected?.doc ?? live).toJSON()),
        mapping: projected?.mapping ?? null,
        text: null,
        map: null,
      };
    }
    return snapshot;
  };
  return {
    body: () => {
      const shot = current();
      shot.text ??= serialize(shot.copy);
      return shot.text;
    },
    projection: () => {
      const shot = current();
      shot.map ??= buildProjectionMap(shot.copy);
      return shot.map;
    },
    toProjected: (pos, assoc = 1) => current().mapping?.map(pos, assoc) ?? pos,
    toLive: (pos, assoc = 1) => current().mapping?.invert().map(pos, assoc) ?? pos,
  };
};
