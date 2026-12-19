/**
 * The novelWriter loss table (#294): every shortcode kind the body reader counted becomes its loss sentence, the
 * table keyed by the shortcode bucket the reader kept. Unknown shortcodes share one sentence that names the tag.
 */

import type { NovelWriterLoss } from './types.js';

const plural = (count: number): string => (count === 1 ? '' : 's');

const SHORTCODE_LOSSES: ReadonlyMap<string, (count: number) => NovelWriterLoss> = new Map<string, (count: number) => NovelWriterLoss>([
  ['alignment', (count) => ({ code: 'field', subject: 'alignment', count, message: `${count} alignment or indentation marker${plural(count)} kept their text but not their placement.` })],
  ['layout', (count) => ({ code: 'shortcode', subject: 'shortcode', value: 'layout', count, message: `${count} vertical-space or page-break shortcode${plural(count)} were left out.` })],
  ['field-shortcode', (count) => ({ code: 'shortcode', subject: 'shortcode', value: 'field', count, message: `${count} word-count field shortcode${plural(count)} were left out.` })],
  ['footnote-reference', (count) => ({ code: 'field', subject: 'footnote-reference', count, message: `${count} footnote reference${plural(count)} had no matching footnote comment and were left out.` })],
]);

/** The loss for each shortcode bucket the body reader counted, in the order the buckets were first seen. */
export function shortcodeLosses(shortcodes: ReadonlyMap<string, number>): NovelWriterLoss[] {
  const out: NovelWriterLoss[] = [];
  for (const [tag, count] of shortcodes) {
    const known = SHORTCODE_LOSSES.get(tag);
    out.push(
      known === undefined
        ? { code: 'shortcode', subject: 'shortcode', value: tag, count, message: `${count} ${tag} shortcode${plural(count)} kept their text but not their formatting.` }
        : known(count),
    );
  }
  return out;
}
