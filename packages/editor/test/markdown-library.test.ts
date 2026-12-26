/**
 * The Markdown boundary's library ships in the first load (editor-engine.md §12, D8). Its stock raw-HTML handler parses the value
 * with a whole HTML parser that Caotang's own `html` handler (parse-handlers.ts) replaces, so the pinned package is patched to
 * leave that parser out. A version change or a dropped patch would bring it back into every first load without failing anything else.
 */
import { readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const lib = new URL('../node_modules/@handlewithcare/remark-prosemirror/lib/', import.meta.url);

describe('the Markdown boundary library', () => {
  it('imports no HTML parser', () => {
    const sources = readdirSync(lib).filter((file) => file.endsWith('.js'));
    expect(sources).toContain('mdast-util-to-prosemirror.js');
    for (const file of sources) {
      expect(readFileSync(new URL(file, lib), 'utf8'), file).not.toMatch(/from ["'](?:hast-util-from-html|parse5)["']/);
    }
  });
});
