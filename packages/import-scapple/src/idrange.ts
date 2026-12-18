/**
 * Scapple's connection-list spelling (#295): comma-separated note ids and inclusive `start-end` runs, capped at the
 * connections one note may list and counting the parts that are neither an id nor a range.
 */

import { CONNECTIONS_PER_NOTE } from './limits.js';

/** Borrowed only as the documented ID-range rule from MIT `mcp-scapple`: comma parts, with inclusive `start-end` runs. */
export function parseScappleIdRangeDetailed(value: string, limit = CONNECTIONS_PER_NOTE): { readonly ids: number[]; readonly truncated: boolean; readonly invalid: number } {
  const ids: number[] = [];
  let truncated = false;
  let invalid = 0;
  for (const part of value.split(',')) {
    const trimmed = part.trim();
    if (trimmed === '') continue;
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(trimmed);
    if (range !== null) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (end < start) invalid += 1;
      else for (let id = start; id <= end; id += 1) {
        if (ids.length >= limit) {
          truncated = true;
          break;
        }
        ids.push(id);
      }
      if (truncated) break;
      continue;
    }
    if (/^\d+$/.test(trimmed)) {
      if (ids.length >= limit) {
        truncated = true;
        break;
      }
      ids.push(Number(trimmed));
    } else invalid += 1;
  }
  return { ids: [...new Set(ids)], truncated, invalid };
}

/** Reads Scapple's comma-and-inclusive-range id spelling (`1,3-5,7`). */
export function parseScappleIdRange(value: string): number[] {
  return parseScappleIdRangeDetailed(value).ids;
}
