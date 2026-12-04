/**
 * halls.md §4.3: NovelCrafter's and Obsidian's importers keep their own codex type lists and must not widen them to the types the store
 * gained for halls. A mapping with no source in those formats is a lie, so each list stays a subset of the store's enum, and that is checked.
 */

import { describe, expect, it } from 'vitest';
import { CODEX_TYPES as STORE_TYPES } from '../packages/store/src/codex-fields.js';
import { CODEX_TYPES as NOVELCRAFTER_TYPES } from '../packages/import-novelcrafter/src/codex.js';
import { CODEX_TYPES as OBSIDIAN_TYPES } from '../packages/import-obsidian/src/vault.js';

describe('importer codex type copies', () => {
  for (const [name, types] of [['NovelCrafter', NOVELCRAFTER_TYPES], ['Obsidian', OBSIDIAN_TYPES]] as const) {
    it(`${name}'s list is a subset of the store enum and leaves out the hall types`, () => {
      for (const type of types) expect(STORE_TYPES).toContain(type);
      for (const type of ['source', 'term', 'authority']) expect(types as readonly string[]).not.toContain(type);
    });
  }
});
