/**
 * `packages/bus/test/command-bus-spec.ts` — §9's command-registry table, read out of
 * `docs/architecture/command-bus.md`.
 *
 * Two suites hold the bus against that table: `registry.test.ts` compares every name and
 * column of §9 with the registry, and `concurrency.test.ts` reads which rows carry
 * `expectedRevision?` for §6's guard. Both used to parse the table themselves; this module is
 * the one reader. A guard whose subject is a document has to read that document — a
 * hand-copied duplicate of §9's table would only prove the copy still matches itself.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect } from 'vitest';

const specPath = resolve(__dirname, '../../../docs/architecture/command-bus.md');

export interface SpecRow {
  name: string;
  agentRisk: string;
  undo: string;
  /** §9's "Params (essentials)" cell, verbatim — backticks and all. */
  params: string;
}

/**
 * §9's rows, read from the spec.
 *
 * Only the **first cell** of each row is scanned: the Notes column legitimately
 * backticks *other* command and tool names (`binder.restructure`, `codex.write`,
 * `scene.draft`), and those are names the registry must not contain. The final
 * view row packs three names into one cell, so every backticked name in cell 0
 * counts.
 */
export function readSpecRegistry(): SpecRow[] {
  const spec = readFileSync(specPath, 'utf8');
  const heading = '## 9. v0.1 command registry';
  const at = spec.indexOf(heading);
  // **Asserted on `indexOf`, not on the slice — the finding.** This read the
  // slice and checked `section.length > 0`, but `String.slice(-1)` on a miss
  // returns the file's **last character**, so `section.length` is 1 and the
  // assertion named "§9 not found in command-bus.md" could never fail. A renamed
  // or deleted §9 therefore reported itself 200 lines later as
  // "expected length 18, got 0" — a message about the row count, in a different
  // test, naming neither the spec nor the heading. `indexOf` is the one value
  // that is `-1` exactly when the heading is absent.
  expect(at, '§9 not found in command-bus.md').toBeGreaterThanOrEqual(0);
  const section = spec.slice(at);
  const rows: SpecRow[] = [];
  for (const line of section.split('\n')) {
    if (!line.startsWith('|')) continue;
    // Split on unescaped pipes only: §9's params column contains `type: 'folder'\|'document'`,
    // and a naive split shifts every later column by one.
    const cells = line.split(/(?<!\\)\|/).map((c) => c.trim());
    const first = cells[1] ?? '';
    const names = [...first.matchAll(/`([a-z][a-zA-Z]*\.[a-zA-Z]+)`/g)].map((m) => m[1] ?? '');
    if (names.length === 0) continue;
    // "never (direct)" and "compensable (delete artifact)" are the enum plus a
    // gloss; `project.deleteNode`'s risk is emphasised in the spec as **never**.
    const strip = (cell: string | undefined): string =>
      (cell ?? '').replace(/\*\*/g, '').replace(/\s*\(.*\)$/, '');
    const agentRisk = strip(cells[3]);
    const undo = strip(cells[4]);
    const params = cells[2] ?? '';
    for (const name of names) rows.push({ name, agentRisk, undo, params });
  }
  return rows;
}

/**
 * §9's Params cell → the **top-level** key names of its `{a, b: Type, c?}` literal.
 *
 * `undefined` for a cell that is not a literal — today the view rows, whose
 * params §9 states as the word "various". The exemption is earned by that word,
 * not by a name list, and the set of exempt rows is asserted separately, so a
 * future row that says "various" fails instead of joining a silent hole.
 *
 * **Keys, not types.** `type: 'folder'\|'document'` and `entries: CodexUpsert[]`
 * are read for their key alone. §9 is a *key* contract; its types live in
 * command.ts and codex.md, and comparing them here would be inventing a type
 * system the spec does not have. `CodexUpsert[]` is the one shape in this column
 * that is not expanded at all — see the `CodexUpsertOp` gap, which has its own
 * build row rather than being folded in here.
 */
export function specParamKeys(cell: string): string[] | undefined {
  // **Backticks first, and this is load-bearing.** Every Params cell in §9 is a
  // code span, so a parser that forgot to strip them sees no literal, returns
  // `undefined` for *every* row, and reports an all-exempt, perfectly clean
  // table. That is not hypothetical — it is what this file's own first draft
  // did, and the exempt-count assertion below is the control that caught it.
  const trimmed = cell.replace(/`/g, '').replace(/\*\*/g, '').trim();
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return undefined;

  // Split on commas at nesting depth 0, so `patch: {status?, label?}` stays one
  // part and contributes the key `patch` rather than four nested ones.
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of trimmed.slice(1, -1)) {
    if (ch === '{' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ']') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  parts.push(current);

  return parts
    .map((part) =>
      part
        .trim()
        // `entries: CodexUpsert[]` → `entries`; the annotation after the colon is
        // the type, which this guard does not compare.
        .split(':')[0]!.trim()
        .replace(/\?$/, '')
        .replace(/\[\]$/, ''),
    )
    // `{}` is a command that takes no params (`asset.sweep`): an empty cell, not a key named "".
    .filter((key) => key !== '');
}
