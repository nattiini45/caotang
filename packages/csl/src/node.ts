/**
 * The citation style set in Node (csl.md §14): the CLI, the SDK and the MCP server read `styles/` from the installed package, the way
 * `@caotang/pdf-fonts/node-loader` reads its fonts. A subpath of its own, so the browser bundle never sees `node:fs`.
 *
 * Where it looks, in order:
 *
 * 1. `csl/<path>` beside the running module. The MCPB bundle stages the style set there, beside `caotang-mcp.mjs`, so the installed
 *    server needs no `node_modules`.
 * 2. `@caotang/csl/<path>`, resolved from the running module: a checkout, and the built bundle run in place.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { StyleFileReader } from './assets.js';

/** The places a style-set file is read from, in the order they are tried. */
export function styleFileCandidates(path: string, moduleUrl: string = import.meta.url): string[] {
  const candidates = [join(dirname(fileURLToPath(moduleUrl)), 'csl', path)];
  try {
    candidates.push(createRequire(moduleUrl).resolve(`@caotang/csl/${path}`));
  } catch {
    // Not resolvable from here: the staged copy, if any, is the only place.
  }
  return candidates;
}

/**
 * Reads one file of the style set: `styles/apa.csl`, `styles/locales/locales-en-US.xml`. A path that leaves the set is refused, so
 * nothing a host names can read a file beside it.
 */
export function citationStyleReaderInNode(moduleUrl: string = import.meta.url): StyleFileReader {
  return async (path) => {
    if (path.includes('..')) throw new Error(`${path} is not a file of the citation style set`);
    const candidates = styleFileCandidates(path, moduleUrl);
    for (const candidate of candidates) {
      try {
        return await readFile(candidate, 'utf8');
      } catch {
        // Try the next place.
      }
    }
    throw new Error(`${path} is not at ${candidates.join(' or ')}`);
  };
}
