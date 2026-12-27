/**
 * JSON that goes inside a spotlight envelope (context/untrusted.ts).
 *
 * `neutralise` reveals hidden characters as `\u{…}` and defuses envelope markers with a backslash. Applied after
 * `JSON.stringify`, a backslash inserted inside a JSON string breaks an escape (or, inside a token, the syntax), so an
 * envelope body that looks like JSON no longer parses and a consumer cannot decode its strings — a name after an
 * escaped newline would then be matched only as prose, where the `n` of `\n` hides it. Neutralising each string
 * before serialization lets `JSON.stringify` escape the inserted backslashes, so the envelope body stays valid JSON
 * and decoded string values are what the reader sees, hidden characters revealed and markers defused.
 */

import { neutralise } from '@caotang/context';

function neutraliseValue(value: unknown): unknown {
  if (typeof value === 'string') return neutralise(value);
  if (Array.isArray(value)) return value.map(neutraliseValue);
  if (value !== null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        const safeKey = neutralise(key);
        if (Object.hasOwn(out, safeKey)) {
          throw new Error(
            'An envelope value has two member names that become the same after hidden characters and markers are neutralised, so it cannot be serialized without losing one. Rename the colliding member.',
          );
        }
        out[safeKey] = neutraliseValue(item);
      }
      return out;
    }
  }
  return value;
}

/** `JSON.stringify(value)` with every string (keys included) neutralised first, so the text stays valid JSON in an envelope. */
export function envelopeJson(value: unknown): string {
  return JSON.stringify(neutraliseValue(value)) ?? '';
}
